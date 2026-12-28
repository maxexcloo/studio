import StudioKit
import SwiftUI

/// Short words that wrap across as many lines as they need.
struct Flow: Layout {
  var spacing = 8.0

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    place(subviews, in: proposal.width ?? .infinity).size
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    for (view, point) in zip(subviews, place(subviews, in: bounds.width).points) {
      view.place(
        at: CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y), proposal: ProposedViewSize(width: bounds.width, height: nil))
    }
  }

  private func place(_ views: Subviews, in width: Double) -> (points: [CGPoint], size: CGSize) {
    var points: [CGPoint] = []
    var (x, y, line, widest) = (0.0, 0.0, 0.0, 0.0)
    for view in views {
      let size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
      if x > 0, x + size.width > width { (x, y, line) = (0, y + line + spacing, 0) }
      points.append(CGPoint(x: x, y: y))
      x += size.width + spacing
      line = max(line, size.height)
      widest = max(widest, x - spacing)
    }
    return (points, CGSize(width: min(widest, width), height: y + line))
  }
}

/// A word or two about something, or a choice that can be taken off.
struct TasteTag: View {
  let text: String
  /// What sort of thing it is, said faintly before it.
  var kind = ""
  var prominent = false
  var remove: (() -> Void)?

  var body: some View {
    if let remove {
      Button(action: remove) {
        HStack(spacing: 4) {
          if !kind.isEmpty { Text(kind).foregroundStyle(.secondary) }
          Text(text)
          Image(systemName: "xmark").font(.caption2.bold()).foregroundStyle(.secondary)
        }
        .modifier(Shape(prominent: prominent, tall: true))
        .contentShape(.rect.inset(by: -4))
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Remove \(text)")
      .accessibilityValue(kind)
    } else {
      Text(text).modifier(Shape(prominent: prominent, tall: false))
    }
  }

  private struct Shape: ViewModifier {
    let prominent: Bool
    let tall: Bool
    @Environment(\.dynamicTypeSize) private var type

    func body(content: Content) -> some View {
      content
        .font(tall ? .subheadline : .caption.weight(prominent ? .semibold : .medium))
        .lineLimit(type.isAccessibilitySize ? 4 : 1)
        .foregroundStyle(prominent || tall ? .primary : .secondary)
        .padding(.horizontal, tall ? 12 : 8)
        .padding(.vertical, tall ? 8 : 4)
        .background(.quaternary, in: .rect(cornerRadius: type.isAccessibilitySize ? 16 : 100))
    }
  }
}

/// A row of small pictures that open together.
struct ThumbStrip: View {
  @Environment(Router.self) private var router
  let ids: [Int]
  var side = 64.0

  var body: some View {
    ScrollView(.horizontal) {
      LazyHStack(spacing: 8) {
        ForEach(ids, id: \.self) { id in
          Button { router.open(.item(ItemRoute(id: id, ids: ids))) } label: {
            MediaImage(id: id, size: CGSize(width: side, height: side)).clipShape(.rect(cornerRadius: 8))
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Open Item")
        }
      }
    }
    .scrollIndicators(.hidden)
    .frame(height: side)
  }
}

/// Rows shown a few at a time, with the rest at a press.
struct Preview<Item, ID: Hashable, Row: View>: View {
  let items: [Item]
  let id: KeyPath<Item, ID>
  var few = 5
  @ViewBuilder let row: (Item) -> Row
  @State private var all = false

  var body: some View {
    ForEach(all || items.count <= few + 1 ? items : Array(items.prefix(few)), id: id, content: row)
    if !all, items.count > few + 1 {
      Button("Show All \(items.count)") { withAnimation { all = true } }
    }
  }
}

extension View {
  /// Room for a finger around a small symbol or word, without making its row taller.
  @ViewBuilder func tappable() -> some View {
    #if os(iOS)
      frame(minWidth: 44, minHeight: 44).contentShape(.rect).padding(.vertical, -8)
    #else
      frame(minWidth: 28, minHeight: 24).contentShape(.rect)
    #endif
  }

  /// The system's own sheet at half height, which scrolling grows.
  func drawer() -> some View {
    presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
  }

  /// Says what was just done, with its Undo, for a few seconds over the screen's foot.
  func notices(_ dream: Dream) -> some View { modifier(Notices(dream: dream)) }

  /// Asks for a line or two of text.
  func asks(_ ask: Binding<TextAsk?>) -> some View { modifier(Asking(ask: ask)) }
}

private struct Notices: ViewModifier {
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.accessibilityReduceMotion) private var calm
  @Environment(\.accessibilityVoiceOverEnabled) private var spoken
  let dream: Dream

  func body(content: Content) -> some View {
    content
      .safeAreaInset(edge: .bottom) {
        if let notice = dream.notice {
          HStack(spacing: 16) {
            Text(notice.text).font(.subheadline).padding(.vertical, 12).lineLimit(type.isAccessibilitySize ? 4 : 2)
            if let run = notice.run {
              Button {
                dream.notice = nil
                run()
              } label: {
                Text(notice.action).tappable()
              }
              .font(.subheadline.bold())
            }
          }
          .padding(.horizontal, 16)
          .glassEffect(.regular.interactive(), in: .capsule)
          .padding()
          .transition(calm ? .opacity : .move(edge: .bottom).combined(with: .opacity))
          .task(id: notice.id) {
            AccessibilityNotification.Announcement(notice.text).post()
            guard (try? await Task.sleep(for: .seconds(spoken ? 30 : 7))) != nil, dream.notice?.id == notice.id else { return }
            dream.notice = nil
          }
        }
      }
      .animation(.snappy, value: dream.notice?.id)
      .onDisappear { dream.notice = nil }
  }
}

/// A question answered in a line or two.
struct TextAsk: Identifiable {
  let id = UUID()
  let title: String
  let label: String
  let action: String
  var text = ""
  var optional = false
  /// Takes more than a line, on a page of its own.
  var long = false
  let run: (String) -> Void
}

private struct Asking: ViewModifier {
  @Binding var ask: TextAsk?
  @State private var text = ""

  func body(content: Content) -> some View {
    content
      .alert(ask?.title ?? "", isPresented: shown(long: false), presenting: ask) { ask in
        TextField(ask.label, text: $text)
        Button("Cancel", role: .cancel) {}
        Button(ask.action) { finish(ask) }
      }
      .sheet(isPresented: shown(long: true)) {
        if let ask { page(ask) }
      }
      .onChange(of: ask?.id) { if let ask { text = ask.text } }
  }

  private func page(_ ask: TextAsk) -> some View {
    NavigationStack {
      Form { TextField(ask.label, text: $text, axis: .vertical).lineLimit(4...12).labelsHidden().accessibilityLabel(ask.label) }
        .formStyle(.grouped)
        .navigationTitle(ask.title)
        #if os(iOS)
          .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("Cancel") { self.ask = nil } }
          ToolbarItem(placement: .confirmationAction) {
            Button(ask.action) {
              finish(ask)
              self.ask = nil
            }
            .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
          }
        }
    }
    .drawer()
    #if os(macOS)
      .frame(width: 420, height: 260)
    #endif
  }

  private func shown(long: Bool) -> Binding<Bool> {
    Binding { ask?.long == long } set: { if !$0 { ask = nil } }
  }

  private func finish(_ ask: TextAsk) {
    let answer = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if ask.optional || !answer.isEmpty { ask.run(answer) }
  }
}

/// Things to choose any number of, under headings, with a search.
struct ChoiceList: View {
  struct Choice: Identifiable, Hashable {
    let id: String
    let name: String
    var group = ""
  }

  let title: String
  let choices: [Choice]
  @Binding var chosen: [String]
  @State private var search = ""

  private var groups: [(name: String, choices: [Choice])] {
    let shown = search.isEmpty ? choices : choices.filter { "\($0.name) \($0.group)".localizedStandardContains(search) }
    // Families A–Z, with Other and Cloud last, as every model picker lists them.
    func rank(_ name: String) -> Int { name == "Cloud" ? 2 : name == "Other" ? 1 : 0 }
    return Dictionary(grouping: shown, by: \.group)
      .map { ($0, $1.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }) }
      .sorted { rank($0.0) == rank($1.0) ? $0.0.localizedStandardCompare($1.0) == .orderedAscending : rank($0.0) < rank($1.0) }
  }

  var body: some View {
    List {
      ForEach(groups, id: \.name) { group in
        Section(group.name) {
          ForEach(group.choices) { choice in
            Button { toggle(choice.id) } label: {
              HStack {
                Text(choice.name).foregroundStyle(.primary)
                Spacer()
                if chosen.contains(choice.id) { Image(systemName: "checkmark").foregroundStyle(.tint).fontWeight(.semibold) }
              }
              .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(chosen.contains(choice.id) ? .isSelected : [])
          }
        }
      }
    }
    .overlay { if groups.isEmpty { ContentUnavailableView("No Matches", systemImage: "magnifyingglass") } }
    .searchable(text: $search, prompt: "Search \(title)")
    .navigationTitle(title)
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
    #endif
  }

  private func toggle(_ id: String) {
    if chosen.contains(id) { chosen.removeAll { $0 == id } } else { chosen.append(id) }
  }
}

/// A row naming what is chosen, which opens the list to choose from.
struct ChoicesRow: View {
  let title: String
  let choices: [ChoiceList.Choice]
  @Binding var chosen: [String]
  /// Names what is chosen, whether or not it is still offered.
  let name: (String) -> String

  var body: some View {
    NavigationLink {
      ChoiceList(title: title, choices: choices, chosen: $chosen)
    } label: {
      LabeledContent(title) {
        Text(chosen.isEmpty ? "Any" : chosen.map(name).joined(separator: ", ")).lineLimit(2).multilineTextAlignment(.trailing)
      }
    }
  }
}

extension Dream {
  /// Models as choices under their families, keeping any already chosen.
  func modelChoices(keeping chosen: [String]) -> [ChoiceList.Choice] {
    [GalleryQuery.Kind.image, .video].flatMap { session.catalogue.models[$0] ?? [] }
      .filter { !$0.unreviewed || chosen.contains($0.id) }
      .map { ChoiceList.Choice(id: $0.id, name: $0.name, group: $0.family) }
  }

  func loraChoices(keeping chosen: [String]) -> [ChoiceList.Choice] {
    session.catalogue.loras.values.filter { !$0.unreviewed || chosen.contains($0.id) }
      .map { ChoiceList.Choice(id: $0.id, name: $0.name, group: family($0.family)) }
  }

  /// A family by the name its models give it.
  func family(_ key: String) -> String {
    let all = familyNames.value ?? []
    guard let family = all.first(where: { $0.id == key }) else { return key.isEmpty ? "Other" : key }
    // Two that share a name say what they make.
    guard all.count(where: { $0.name == family.name }) > 1 else { return family.name }
    return "\(family.name) (\(family.kind == "video" ? "Videos" : "Images"))"
  }
}
