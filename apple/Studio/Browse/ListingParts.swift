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
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 10) {
          if root { SitePicker().fixedSize() }
          kinds.pickerStyle(.segmented).labelsHidden().fixedSize()
          Spacer(minLength: 0)
          buttons
        }
        VStack(alignment: .leading, spacing: 8) {
          HStack(spacing: 10) {
            if root { SitePicker().fixedSize() }
            Spacer(minLength: 0)
            buttons
          }
          kinds.pickerStyle(.segmented).labelsHidden()
        }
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

  private var buttons: some View {
    HStack(spacing: 8) { tools }.buttonStyle(.bordered).menuStyle(.button).buttonBorderShape(.capsule).fixedSize()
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
      #if os(iOS)
        Image(systemName: "chevron.down").font(.caption2.bold()).foregroundStyle(.secondary)
      #endif
    }
    .foregroundStyle(.primary)
  }
}

extension LabelStyle where Self == ToolbarLabelStyle {
  /// Names a toolbar's tools on a Mac, whose window has room for them.
  static var toolbar: ToolbarLabelStyle { ToolbarLabelStyle() }
}

struct ToolbarLabelStyle: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    #if os(macOS)
      Label(configuration).labelStyle(.titleAndIcon)
    #else
      Label(configuration)
    #endif
  }
}
