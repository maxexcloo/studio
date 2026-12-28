import StudioKit
import SwiftUI

extension BrowseStore {
  func marks(_ find: Find) -> FindMarks {
    var marks = FindMarks(liked: liked(find), imported: imported(find) != nil, busy: busy.contains(find.id))
    switch find {
    case .model(let model):
      marks.imported = false
      if civitai.has(model.id) {
        (marks.status, marks.good) = ("Installed", true)
      } else if let works = civitai.works(model.type, model.modelVersions.map(\.baseModel)) {
        (marks.status, marks.good) = works ? ("Works Here", true) : ("Won't Run Here", false)
      }
      if model.modelVersions.first?.images.first?.hasPositivePrompt == true { marks.made = FindMarks.prompted }
    case .media: if find.prompt != nil { marks.made = FindMarks.prompted }
    case .post(let post):
      marks.veil = reddit.choices.veil(post)
      if let tool = post.metadata?.tool, !tool.isEmpty { marks.made = tool == "ComfyUI" ? FindMarks.comfy : FindMarks.prompted }
    }
    return marks
  }
}

extension View {
  /// Where a viewer of the find zooms from.
  @ViewBuilder func opensFind(_ id: Find.ID, in space: Namespace.ID?) -> some View {
    if let space { matchedTransitionSource(id: id, in: space) } else { self }
  }

  @ViewBuilder func zoomsFrom(_ id: Find.ID, in space: Namespace.ID?) -> some View {
    #if os(iOS)
      if let space { navigationTransition(.zoom(sourceID: id, in: space)) } else { self }
    #else
      self
    #endif
  }
}

extension View {
  /// Lists a selection's actions at the foot of a listing in place of the tabs.
  func selects(_ selection: Binding<Set<Find.ID>?>, in list: FindList) -> some View { modifier(Selecting(list: list, selection: selection)) }
}

private struct Selecting: ViewModifier {
  @Environment(Session.self) private var session
  @Environment(\.accessibilityReduceMotion) private var calm
  let list: FindList
  @Binding var selection: Set<Find.ID>?

  func body(content: Content) -> some View {
    content
      .overlay(alignment: .bottom) {
        if selection != nil {
          ActionBar { FindSelectionActions(list: list, selection: $selection) }.padding(12)
            .transition(calm ? .opacity : .move(edge: .bottom).combined(with: .opacity))
        }
      }
      .animation(.snappy, value: selection == nil)
      .onChange(of: selection == nil) { session.router.immersed = selection != nil }
      .onDisappear { if selection != nil { session.router.immersed = false } }
      #if os(iOS)
        .toolbarVisibility(selection == nil ? .automatic : .hidden, for: .tabBar)
      #endif
  }
}

/// The bar over a listing while things are selected.
struct FindSelectionBar: ToolbarContent {
  let list: FindList
  @Binding var selection: Set<Find.ID>?

  var body: some ToolbarContent {
    ToolbarItem(placement: .cancellationAction) { Button("Done") { selection = nil } }
    ToolbarItem(placement: .principal) {
      Text(selection?.isEmpty != false ? "Select Items" : "\(selection?.count ?? 0) Selected").font(.headline)
    }
    ToolbarItem(placement: .primaryAction) {
      let all = selection?.count == list.items.count
      Button(all ? "Select None" : "Select All") { selection = all ? [] : Set(list.items.map(\.id)) }
    }
  }
}

private struct FindSelectionActions: View {
  @Environment(Session.self) private var session
  let list: FindList
  @Binding var selection: Set<Find.ID>?

  private var finds: [Find] { list.items.filter { selection?.contains($0.id) == true } }

  var body: some View {
    let browse = session.browse
    let finds = finds
    Group {
      Button("Like", systemImage: "hand.thumbsup") { browse.toggleLike(finds) }
      Button("Dislike", systemImage: "hand.thumbsdown") {
        browse.toggleHidden(finds)
        selection = nil
      }
      Button("Import", systemImage: "square.and.arrow.down") { Task { await importAll(finds) } }
        .disabled(finds.allSatisfy { $0.pictures.isEmpty })
      Menu("Collect", systemImage: "folder.badge.plus") { if !finds.isEmpty { MenuGroups(groups: FindRows(session: session, finds: finds).likes) } }
      if session.has(plugin: "dream") {
        Menu("Project", systemImage: "moon.stars") { if !finds.isEmpty { MenuGroups(groups: FindRows(session: session, finds: finds).projects) } }
      }
    }
    .disabled(finds.isEmpty)
  }

  /// Leaves what didn't import selected, for another try.
  private func importAll(_ finds: [Find]) async {
    let browse = session.browse
    var things: [(find: Find, index: Int)] = []
    for find in finds {
      switch find {
      case .post(let post): things += post.media.indices.map { (find, $0) }
      case .media: things.append((find, 0))
      case .model: things.append((find, 0))
      }
    }
    let failed = await browse.importEach(things.filter { browse.imported($0.find, $0.index) == nil })
    selection = failed.isEmpty ? nil : Set(failed.map(\.find.id))
  }
}

/// A listing's kinds, as symbols where they leave room for the rest, or by name on the Mac.
struct ListingKinds<Kind: Hashable>: View {
  let all: [Kind]
  @Binding var kind: Kind
  let title: (Kind) -> String
  let symbol: (Kind) -> String

  var body: some View {
    Picker("Kind", selection: $kind) {
      ForEach(all, id: \.self) { kind in
        #if os(iOS)
          Image(systemName: symbol(kind)).accessibilityLabel(title(kind))
        #else
          Text(title(kind))
        #endif
      }
    }
    .pickerStyle(.segmented)
    .labelsHidden()
    .fixedSize()
  }
}

/// The one row over a listing, which scrolls away with its tiles: its search, kinds, Review and what narrows it,
/// then its order and filters in one menu, and Select.
struct ListingBar<Kinds: View, Chips: View, Options: View>: View {
  @Environment(\.horizontalSizeClass) private var sizeClass
  let search: String
  let filters: Int
  let empty: Bool
  let unsearch: () -> Void
  /// Deals the listing one at a time, where it can be.
  let review: (() -> Void)?
  let select: () -> Void
  @ViewBuilder let kinds: Kinds
  @ViewBuilder let chips: Chips
  @ViewBuilder let options: Options

  private var narrow: Bool { sizeClass == .compact }

  var body: some View {
    HStack(spacing: 0) {
      ScrollView(.horizontal) {
        HStack(spacing: 8) {
          if !search.isEmpty { FilterChip(label: "Search: \(search)", remove: unsearch) }
          kinds
          if let review {
            Button(action: review) {
              if narrow { Image(systemName: "rectangle.stack") } else { Label("Review", systemImage: "rectangle.stack") }
            }
            .accessibilityLabel("Review")
            .help("Review These One at a Time")
          }
          chips
        }
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .frame(minHeight: 44)
      }
      .scrollIndicators(.hidden)
      Menu { options } label: {
        HStack(spacing: 4) {
          Image(systemName: filters > 0 ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease")
          if filters > 0 { Text(filters, format: .number).monospacedDigit() }
          if !narrow { Text("Sort & Filter") }
        }
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(.rect)
      }
      .menuStyle(.button)
      .menuIndicator(.hidden)
      .buttonStyle(.borderless)
      .fixedSize()
      .accessibilityLabel("Sort & Filter")
      .accessibilityValue(filters > 0 ? BrowseStore.count(filters, "filter") : "")
      .accessibilityIdentifier("sort-filter")
      .padding(.trailing, 8)
      Button(action: select) {
        Group { if narrow { Image(systemName: "checkmark.circle") } else { Text("Select") } }
          .frame(minWidth: 44, minHeight: 44)
          .contentShape(.rect)
      }
      .buttonStyle(.borderless)
      .accessibilityLabel("Select")
      .disabled(empty)
      .padding(.trailing, narrow ? 4 : 16)
    }
    .chip()
    .font(.subheadline)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .padding(.vertical, 4)
  }
}

/// What ends a listing: more on its way, a pause that asks, or why there is no more.
struct FindFooter: View {
  let list: FindList

  var body: some View {
    VStack(spacing: 10) {
      if !list.items.isEmpty {
        switch list.state {
        case .loading: ProgressView()
        case .paused: more
        case .failed(let message):
          Text(message)
          Button("Try Again") { list.more() }.buttonStyle(.bordered)
        case .ready, .done: EmptyView()
        }
      }
      if list.searched { Text("Found by search, as this profile lists no posts.") }
      if list.missing > 0 {
        Text("\(list.missing) liked \(list.missing == 1 ? "item is" : "items are") no longer available on Civitai.")
      }
    }
    .font(.footnote)
    .foregroundStyle(.secondary)
    .multilineTextAlignment(.center)
    .frame(maxWidth: .infinity)
    .padding(24)
  }

  @ViewBuilder private var more: some View {
    Text("Searched \(list.read.formatted())").monospacedDigit()
    Button("Search More") { list.more() }.buttonStyle(.bordered)
  }
}

/// A filter in use, removed at a tap.
struct FilterChip: View {
  let label: String
  let remove: () -> Void

  var body: some View {
    Button(action: remove) {
      HStack(spacing: 4) {
        Text(label).lineLimit(1)
        Image(systemName: "xmark").font(.caption2.bold()).foregroundStyle(.secondary)
      }
    }
    .chip()
    .accessibilityLabel("Remove \(label)")
  }
}

/// A place's title and what is known of it, whose menu goes elsewhere.
struct PlacesLabel: View {
  let title: String
  var facts = ""
  var picture: String?

  var body: some View {
    HStack(spacing: 6) {
      if let picture, !picture.isEmpty { RemoteImage(address: picture, size: CGSize(width: 24, height: 24)).clipShape(.circle).accessibilityHidden(true) }
      VStack(spacing: 0) {
        Text(title).font(.headline).lineLimit(1)
        if !facts.isEmpty { Text(facts).font(.caption2).foregroundStyle(.secondary).monospacedDigit().lineLimit(1) }
      }
      #if os(iOS)
        Image(systemName: "chevron.down").font(.caption2.bold()).foregroundStyle(.secondary)
      #endif
    }
    .foregroundStyle(.primary)
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(title)
    .accessibilityValue(facts)
  }
}
