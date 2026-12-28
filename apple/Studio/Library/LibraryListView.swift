import StudioKit
import SwiftUI

/// Models or LoRAs, by type and family.
struct LibraryListView: View {
  @Environment(Session.self) private var session
  @Environment(\.horizontalSizeClass) private var width
  let group: LibraryRow.Group
  #if os(macOS)
    @AppStorage("appearance.accent") private var accent = "studio"
  #endif

  @State private var filter = LibraryFilter()
  @State private var list = LibraryArranged()
  /// Whether `list` has been worked out for what is loaded.
  @State private var arranged = false
  @State private var filtering = false

  private var library: Library { session.library }
  private var rows: [LibraryRow] { group == .models ? library.models : library.loras }
  private var title: String { group == .models ? "Models" : "LoRAs" }

  var body: some View {
    rowsInGroups
    .overlay { standIn }
    .navigationTitle(title)
    .searchable(text: $filter.search, placement: .alwaysShown, prompt: "Search \(title)")
    .findable()
    .toolbar { toolbar }
    .choices(isPresented: $filtering) {
      LibraryFilterView(filter: $filter, choices: list.choices)
    }
    .task { await library.start() }
    .task(id: Arranging(filter: filter, revision: library.revision)) {
      var next = await LibraryGroup.arrange(rows, by: filter, ratings: library.ratings)
      guard !Task.isCancelled else { return }
      next.revision = list.revision + 1
      if arranged { withAnimation(.snappy) { list = next } } else { list = next }
      arranged = library.loaded
    }
    .refreshable { await library.load() }
  }

  private var rowsInGroups: some View {
    #if os(macOS)
      VStack(spacing: 0) {
        showing
        LibraryTable(list: list, ratings: library.ratings, tint: StoreAccent(rawValue: accent).color)
      }
    #else
      List {
        // The first row rather than a bar of its own, which can cover the rows under a search field.
        Section {
          showing.listRowInsets(EdgeInsets()).listRowBackground(Color.clear).listRowSeparator(.hidden)
        }
        .listSectionMargins(.vertical, 0)
        ForEach(list.groups) { group in
          Section { ForEach(group.rows) { LibraryRowView(row: $0) } } header: { heading(group) }
        }
      }
    #endif
  }

  private func heading(_ group: LibraryGroup) -> some View {
    HStack {
      Text(group.title)
      Spacer()
      Text(group.rows.count, format: .number).monospacedDigit()
    }
  }

  private struct Arranging: Equatable {
    let filter: LibraryFilter
    let revision: Int
  }

  @ViewBuilder private var standIn: some View {
    if let problem = library.problem, !library.loaded {
      LoadFailure(message: problem) { await library.load() }
    } else if !library.loaded {
      ProgressView()
    } else if arranged, list.groups.isEmpty {
      if filter.narrowed {
        ContentUnavailableView {
          Label("No Matches", systemImage: "magnifyingglass")
        } actions: {
          Button("Clear") { filter = LibraryFilter(sort: filter.sort) }
        }
      } else {
        ContentUnavailableView("No \(title)", systemImage: group == .models ? "cube" : "wand.and.sparkles")
      }
    }
  }

  /// The types to switch between, then what else narrows the list, each taken off with a tap.
  @ViewBuilder private var showing: some View {
    // There from the start, so nothing moves down once the types are known.
    if !arranged || list.types.count > 1 || !filter.chosen.isEmpty {
      ScrollView(.horizontal) {
        HStack(spacing: 8) {
          if !arranged || list.types.count > 1 {
            choice("All", "")
            ForEach(list.types, id: \.self) { choice(LibraryGroup.title($0), $0) }
          }
          ForEach(LibraryFilter.Facet.allCases.filter { filter.chosen[$0] != nil }) { facet in
            Button { filter.chosen[facet] = nil } label: {
              Label(filter.chosen[facet] ?? "", systemImage: "xmark")
            }
            .accessibilityLabel("Remove \(facet.rawValue): \(filter.chosen[facet] ?? "")")
          }
        }
        .chip()
        #if os(macOS)
          .padding(.horizontal)
        #endif
        .padding(.vertical, 6)
      }
      .scrollIndicators(.hidden)
      .scrollClipDisabled()
    }
  }

  @ViewBuilder private func choice(_ title: String, _ type: String) -> some View {
    let on = filter.type == type
    Button(title) { filter.type = type }
      .chip(on: on)
      .accessibilityAddTraits(on ? .isSelected : [])
  }

  @ToolbarContentBuilder private var toolbar: some ToolbarContent {
    ToolbarItem {
      Menu("Sort", systemImage: "arrow.up.arrow.down") {
        Picker("Sort", selection: $filter.sort) {
          ForEach(LibraryFilter.Sort.allCases) { Text($0.title) }
        }
        .pickerStyle(.inline)
      }
    }
    ToolbarItem {
      Button("Filters", systemImage: filter.chosen.isEmpty ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill") {
        filtering = true
      }
      .accessibilityValue(filter.chosen.isEmpty ? "" : "\(filter.chosen.count) on")
    }
    if session.offers(.civitai) {
      ToolbarItem {
        NavigationLink(value: Route.find(.list(.civitai(CivitaiQuery(types: [group == .models ? "model" : "lora"]))))) {
          Label("Browse Civitai", systemImage: "safari")
        }
      }
    }
    if session.administrator {
      ToolbarItem(placement: width == .compact ? .secondaryAction : .automatic) {
        NavigationLink(value: Route.web(group == .models ? .models : .loras)) {
          Label("Manage in Administration", systemImage: "gearshape")
        }
      }
    }
  }
}

private struct LibraryFilterView: View {
  @Environment(\.dismiss) private var dismiss
  @Binding var filter: LibraryFilter
  let choices: [(LibraryFilter.Facet, [String])]

  var body: some View {
    NavigationStack {
      Form {
        ForEach(choices, id: \.0) { facet, values in
          Picker(facet.rawValue, selection: $filter.chosen[facet]) {
            Text("Any").tag(String?.none)
            ForEach(values, id: \.self) { Text($0).tag(String?.some($0)) }
          }
        }
      }
      .formStyle(.grouped)
      .navigationTitle("Filters")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Reset") { filter.chosen = [:] }.disabled(filter.chosen.isEmpty)
        }
        ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
      }
    }
    .presentationDetents([.medium, .large])
    #if os(macOS)
      .frame(width: 380, height: 400)
    #endif
  }
}

#if os(iOS)
  /// A model or LoRA in a list. Swiping has what is done with it most; a wide window shows it as buttons.
  struct LibraryRowView: View {
    @AppStorage("appearance.accent") private var accent = "studio"
    @Environment(Session.self) private var session
    @Environment(Router.self) private var router
    @Environment(\.horizontalSizeClass) private var width
    let row: LibraryRow

    var body: some View {
        NavigationLink(value: Route.libraryItem(kind: row.group.rawValue, id: row.id)) {
          HStack(spacing: 14) {
            words
            Spacer(minLength: 0)
            if width != .compact {
              uses.buttonStyle(.light)
            } else if row.makes {
              // The rest are on its page and by a swipe, as a phone has room for one.
              LibraryUses(row: row, tests: false).labelStyle(.iconOnly).foregroundStyle(.tint)
                .frame(minWidth: 44, minHeight: 44).buttonStyle(.light)
            }
          }
          .padding(.vertical, 2)
        }
        .swipeActions(edge: .leading) {
          LibraryRating(row: row, dislikes: false).tint(.green)
          LibraryRating(row: row, likes: false).tint(.red)
        }
        .swipeActions { LibraryUses(row: row).tint(tint) }
        .contextMenu { LibraryItemMenu(row: row) }
    }

    private var tint: Color { StoreAccent(rawValue: accent).color }

    private var uses: some View {
      HStack(spacing: 14) {
        LibraryRating(row: row, dislikes: false).labelStyle(.iconOnly)
          .foregroundStyle(session.library.ratings[row.id] == true ? AnyShapeStyle(.green) : AnyShapeStyle(.secondary))
        LibraryUses(row: row).labelStyle(.titleAndIcon).font(.subheadline)
      }
      .foregroundStyle(.tint)
    }

    private var words: some View {
      HStack(spacing: 12) {
        if row.group == .loras {
          Cover(id: row.cover, symbol: "wand.and.sparkles", width: 56)
            .clipShape(.rect(cornerRadius: 10))
        }
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 6) {
            Text(row.name).font(.body.weight(.medium)).lineLimit(2)
            if width == .compact, row.group == .loras, session.library.ratings[row.id] == true {
              Image(systemName: "hand.thumbsup.fill").font(.caption).foregroundStyle(.green).accessibilityLabel("Liked")
            }
          }
          if !row.line.isEmpty { Text(row.line).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
          if !row.marks.isEmpty {
            Text(row.marks).font(.caption).foregroundStyle(row.alert == nil ? .secondary : Color.orange)
          }
        }
      }
    }
  }
#endif

/// Using a model or LoRA, and testing one that has strengths to compare.
struct LibraryUses: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let row: LibraryRow
  var tests = true

  var body: some View {
    if row.makes {
      Button("Use in Composer", systemImage: "sparkles") {
        if let start = session.library.draft(row) { router.sheet = .composer(start) }
      }
    }
    if tests, row.tests(in: session) {
      Button("Test…", systemImage: "flask") { router.sheet = .strengths(row.id) }
    }
  }
}

/// Liking and disliking a LoRA in Taste.
struct LibraryRating: View {
  @Environment(Session.self) private var session
  let row: LibraryRow
  /// Either is off where there is only room for what is done most, or each is a colour of its own.
  var likes = true
  var dislikes = true

  var body: some View {
    if row.rates(in: session) {
      let liked = session.library.ratings[row.id]
      if likes {
        Button(liked == true ? "Undo Like" : "Like", systemImage: liked == true ? "hand.thumbsup.fill" : "hand.thumbsup") {
          session.library.rate(row.id, true)
        }
        .sensoryFeedback(.impact(weight: .light), trigger: liked)
      }
      if dislikes {
        Button(liked == false ? "Undo Dislike" : "Dislike", systemImage: liked == false ? "hand.thumbsdown.fill" : "hand.thumbsdown") {
          session.library.rate(row.id, false)
        }
      }
    }
  }
}

/// What can be done with a model or LoRA, the same from its row and its page.
struct LibraryItemMenu: View {
  @Environment(Router.self) private var router
  let row: LibraryRow

  var body: some View {
    Section {
      LibraryUses(row: row)
      if let query = row.gallery {
        Button("Show in Gallery", systemImage: "photo.on.rectangle") { router.open(.gallery(query)) }
      }
    }
    Section { LibraryRating(row: row) }
    Section {
      if !row.triggers.isEmpty {
        Button("Copy Trigger Words", systemImage: "doc.on.doc") { Pasteboard.copy(row.triggers.joined(separator: ", ")) }
      }
      if let source = row.source {
        SourceLink("Open Source Page", symbol: "arrow.up.right.square", to: source)
      }
    }
  }
}

extension LibraryRow {
  /// Whether something can be made with it.
  var makes: Bool { installed && kind != nil }

  /// Whether its strengths can be compared, which only a picture shows at a glance.
  func tests(in session: Session) -> Bool { group == .loras && kind == "image" && installed && session.has(plugin: "compare") }

  /// Whether it can be liked in Taste.
  func rates(in session: Session) -> Bool { group == .loras && installed && session.has(plugin: "taste") }

  /// What it has made.
  var gallery: GalleryQuery? {
    guard let kind = kind.flatMap(GalleryQuery.Kind.init) else { return nil }
    var query = GalleryQuery(kind: kind)
    if group == .models { query.models = [id] } else { query.loras = [id] }
    return query
  }
}

extension SearchFieldPlacement {
  /// Under the title rather than waiting for a pull, where a list is long enough to search first.
  static var alwaysShown: Self {
    #if os(iOS)
      .navigationBarDrawer(displayMode: .always)
    #else
      .automatic
    #endif
  }
}

/// Copies words to the clipboard.
enum Pasteboard {
  static func copy(_ text: String) {
    #if os(iOS)
      UIPasteboard.general.string = text
    #else
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(text, forType: .string)
    #endif
  }
}
