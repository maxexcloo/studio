import StudioKit
import SwiftUI

/// A tile that opens its find, or in a feed a card with its name and actions under it.
struct FindCell: View {
  @Environment(Session.self) private var session
  @Environment(\.zoomSpace) private var space
  let find: Find
  let size: CGSize
  let footer: Double
  let playing: Bool
  let badges: Bool
  let captions: Bool
  let query: FindQuery
  @Binding var selection: Set<Find.ID>?

  var body: some View {
    let browse = session.browse
    VStack(spacing: 0) {
      if footer > 0, find.pictures.isEmpty {
        Button(action: open) { words(browse) }.buttonStyle(.plain).accessibilityIdentifier("find")
      } else {
      Button(action: open) {
        FindTile(
          find: find, size: CGSize(width: size.width, height: size.height - footer), marks: browse.marks(find), playing: playing,
          badges: badges, captions: captions, headed: footer == 0, selected: selection.map { $0.contains(find.id) }
        )
        .equatable()
      }
      .buttonStyle(.plain)
      .opensFind(find.id, in: space)
      .accessibilityIdentifier("find")
      }
      if footer > 0 { card(browse).frame(height: find.pictures.isEmpty ? 48 : footer) }
    }
    .background { if footer > 0 { Rectangle().fill(.background.secondary) } }
    .clipShape(.rect(cornerRadius: footer > 0 ? 14 : 0))
    .contextMenu { FindMenu(find: find) { selection = [find.id] } }
  }

  private func open() {
    if selection != nil {
      if selection!.remove(find.id) == nil { selection!.insert(find.id) }
    } else {
      session.browse.open(find, among: query)
    }
  }

  /// A post without a picture: its name, then how it starts.
  private func words(_ browse: BrowseStore) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(alignment: .top) {
        Text(find.title).font(.subheadline.weight(.semibold)).lineLimit(2)
        Spacer(minLength: 0)
        if let on = selection?.contains(find.id) {
          Image(systemName: on ? "checkmark.circle.fill" : "circle").foregroundStyle(on ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
        }
      }
      Text(find.byline).font(.caption).foregroundStyle(.secondary).lineLimit(1)
      if case .post(let post) = find, let text = browse.excerpt(post) { Text(text).font(.footnote).foregroundStyle(.secondary) }
      Spacer(minLength: 0)
    }
    .multilineTextAlignment(.leading)
    .padding([.horizontal, .top], 12)
    .frame(width: size.width, height: size.height - 48, alignment: .topLeading)
    .contentShape(.rect)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(selection?.contains(find.id) == true ? .isSelected : [])
  }

  private func card(_ browse: BrowseStore) -> some View {
    let liked = browse.liked(find)
    return VStack(alignment: .leading, spacing: 4) {
      if !find.pictures.isEmpty {
        Text(find.title).font(.subheadline.weight(.semibold)).lineLimit(2)
        Text(find.byline).font(.caption).foregroundStyle(.secondary).lineLimit(1)
        Spacer(minLength: 0)
      }
      HStack(spacing: 16) {
        Button("Like", systemImage: liked ? "hand.thumbsup.fill" : "hand.thumbsup") { browse.toggleLike([find]) }
            .accessibilityAddTraits(liked ? .isSelected : [])
          .tint(liked ? .green : nil)
        Button("Dislike", systemImage: "hand.thumbsdown") { browse.toggleHidden([find]) }
        Spacer()
        if let comments = find.comments { count(comments, "bubble.right", "Comments") }
        if let likes = find.likes { count(likes, find.site == .reddit ? "arrow.up" : "hand.thumbsup", find.site == .reddit ? "Score" : "Likes") }
        Menu("More", systemImage: "ellipsis") { FindMenu(find: find) { selection = [find.id] } }
      }
      .labelStyle(.iconOnly)
      .buttonStyle(.borderless)
      .menuStyle(.button)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(12)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }

  private func count(_ count: Int, _ symbol: String, _ name: String) -> some View {
    Label(count.formatted(.number.notation(.compactName)), systemImage: symbol)
      .labelStyle(.titleAndIcon)
      .font(.caption.monospacedDigit())
      .foregroundStyle(.secondary)
      .accessibilityLabel("\(count) \(name)")
  }
}

extension BrowseStore {
  func marks(_ find: Find) -> FindMarks {
    var marks = FindMarks(liked: liked(find), imported: imported(find) != nil, busy: busy.contains(find.id))
    switch find {
    case .model(let model):
      marks.imported = false
      if civitai.has(model.id) {
        (marks.status, marks.good) = ("Installed", true)
      } else if let works = civitai.works(model.type, model.modelVersions.map(\.baseModel)) {
        (marks.status, marks.good) = works ? ("Works Here", true) : (nil, false)
      }
    case .media: break
    case .post(let post): marks.veil = reddit.choices.veil(post)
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

/// Actions in view at the foot of a screen, scrolling sideways where they don't fit.
struct FindBar<Content: View>: View {
  @ViewBuilder let content: Content

  var body: some View {
    ScrollView(.horizontal) { HStack(spacing: 0) { content }.padding(.horizontal, 6) }
      .scrollIndicators(.hidden)
      .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
      .buttonStyle(BarButtonStyle())
      .menuStyle(.button)
      .labelStyle(BarLabelStyle())
      .fixedSize(horizontal: false, vertical: true)
      .clipShape(.capsule)
      .glassEffect(.regular.interactive(), in: .capsule)
      .accessibilityElement(children: .contain)
      .accessibilityLabel("Actions")
  }
}

extension View {
  /// Lists a selection's actions at the foot of a listing in place of the tabs.
  func selects(_ selection: Binding<Set<Find.ID>?>, in list: FindList) -> some View { modifier(Selecting(list: list, selection: selection)) }
}

private struct Selecting: ViewModifier {
  @Environment(Session.self) private var session
  let list: FindList
  @Binding var selection: Set<Find.ID>?

  func body(content: Content) -> some View {
    content
      .overlay(alignment: .bottom) {
        if selection != nil {
          FindBar { FindSelectionActions(list: list, selection: $selection) }.padding(12).transition(.move(edge: .bottom).combined(with: .opacity))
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
      Menu("Collect", systemImage: "folder.badge.plus") { if !finds.isEmpty { FindLikes(finds: finds) } }
      if session.has(plugin: "dream") { ProjectMenu(finds: finds, title: "Project") }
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

extension EnvironmentValues {
  /// Whether a listing's tools sit in a row above it, as on iPad, whose tabs leave its toolbar little room.
  var toolsInHeader: Bool {
    #if os(iOS)
      horizontalSizeClass == .regular
    #else
      false
    #endif
  }
}

/// A listing's kinds, and beside them on iPad its tools.
struct ListingHeader<Kinds: View, Tools: View>: View {
  @Environment(\.toolsInHeader) private var beside
  let root: Bool
  @ViewBuilder let kinds: Kinds
  @ViewBuilder let tools: Tools

  var body: some View {
    if beside {
      HStack(spacing: 10) {
        if root { SitePicker().frame(maxWidth: 220) }
        kinds.pickerStyle(.segmented).labelsHidden().frame(maxWidth: 420)
        Spacer(minLength: 0)
        HStack(spacing: 8) { tools }.buttonStyle(.bordered).menuStyle(.button).buttonBorderShape(.capsule).fixedSize()
      }
      .padding(.horizontal, 12)
    } else {
      Group {
        if root { SitePicker() }
        kinds.pickerStyle(.segmented).labelsHidden()
      }
      .frame(maxWidth: 480)
      .padding(.horizontal, 12)
    }
  }
}

/// A place's own actions, in view above its tiles.
struct PlaceActions<Content: View>: View {
  @ViewBuilder let content: Content

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) { content }
        .labelStyle(.titleAndIcon)
        .buttonStyle(.bordered)
        .menuStyle(.button)
        .buttonBorderShape(.capsule)
        .controlSize(.small)
        .padding(.horizontal, 12)
    }
    .scrollIndicators(.hidden)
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
    .buttonStyle(.bordered)
    .buttonBorderShape(.capsule)
    .controlSize(.small)
    .accessibilityLabel("Remove \(label)")
  }
}

/// A place's title, whose menu goes elsewhere.
struct PlacesLabel: View {
  let title: String

  var body: some View {
    HStack(spacing: 4) {
      Text(title).font(.headline).lineLimit(1)
      Image(systemName: "chevron.down").font(.caption2.bold()).foregroundStyle(.secondary)
    }
    .foregroundStyle(.primary)
  }
}
