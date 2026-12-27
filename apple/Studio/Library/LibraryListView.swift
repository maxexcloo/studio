import StudioKit
import SwiftUI

/// Models or LoRAs, by type and family.
struct LibraryListView: View {
  @Environment(Session.self) private var session
  let group: LibraryRow.Group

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
    .toolbar { toolbar }
    .sheet(isPresented: $filtering) {
      LibraryFilterView(filter: $filter, choices: list.choices)
    }
    .task { await library.start() }
    .task(id: Arranging(filter: filter, rows: rows, ratings: library.ratings)) {
      let next = await LibraryGroup.arrange(rows, by: filter, ratings: library.ratings)
      guard !Task.isCancelled else { return }
      if arranged { withAnimation(.snappy) { list = next } } else { list = next }
      arranged = library.loaded
    }
    .refreshable { await library.load() }
  }

  /// A Mac's own list builds a row slower than a frame, so there the rows are in a stack.
  private var rowsInGroups: some View {
    #if os(macOS)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          showing.padding(.horizontal, -16)
          ForEach(list.groups) { group in
            Section {
              ForEach(group.rows) { row in
                LibraryRowView(row: row)
              }
            } header: {
              heading(group).font(.headline).foregroundStyle(.secondary).padding(.top, 20).padding(.bottom, 6)
            }
          }
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 20)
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
    let rows: [LibraryRow]
    let ratings: [String: Bool]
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
        .buttonStyle(.bordered)
        .buttonBorderShape(.capsule)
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
    if on {
      Button(title) {}.prominent().accessibilityAddTraits(.isSelected)
    } else {
      Button(title) { filter.type = type }
    }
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
      ToolbarItem(placement: .secondaryAction) {
        NavigationLink(value: Route.find(.list(.civitai(CivitaiQuery(types: [group == .models ? "model" : "lora"]))))) {
          Label("Browse Civitai", systemImage: "safari")
        }
      }
    }
    if session.administrator {
      ToolbarItem(placement: .secondaryAction) {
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

/// A model or LoRA in a list. Swiping has what is done with it most; a wide window shows it as buttons.
struct LibraryRowView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.horizontalSizeClass) private var width
  let row: LibraryRow

  var body: some View {
    #if os(macOS)
      HStack(spacing: 14) {
        Button { router.open(.libraryItem(kind: row.group.rawValue, id: row.id)) } label: {
          words.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading).contentShape(.rect)
        }
        uses
      }
      // One control's worth of work each, and one height, so a fast scroll keeps up with the display.
      .buttonStyle(.light)
      .frame(height: 76)
      .overlay(alignment: .bottom) { Rectangle().fill(.separator).frame(height: 1) }
      .contextMenu { LibraryItemMenu(row: row) }
    #else
      NavigationLink(value: Route.libraryItem(kind: row.group.rawValue, id: row.id)) {
        HStack(spacing: 14) {
          words
          if width != .compact {
            Spacer(minLength: 0)
            uses.buttonStyle(.light)
          }
        }
        .padding(.vertical, 2)
      }
      .swipeActions(edge: .leading) { LibraryRating(row: row).tint(.accentColor) }
      .swipeActions { LibraryUses(row: row).tint(.accentColor) }
      .contextMenu { LibraryItemMenu(row: row) }
    #endif
  }

  private var uses: some View {
    HStack(spacing: 14) {
      LibraryRating(row: row, dislikes: false)
      LibraryUses(row: row)
    }
    .labelStyle(.iconOnly)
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
            Image(systemName: "hand.thumbsup.fill").font(.caption).foregroundStyle(.tint).accessibilityLabel("Liked")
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

/// Using a model or LoRA, and testing one that has strengths to compare.
struct LibraryUses: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let row: LibraryRow

  var body: some View {
    if row.installed, row.kind != nil {
      Button("Use in Composer", systemImage: "sparkles") {
        if let start = session.library.draft(row) { router.sheet = .composer(start) }
      }
    }
    if row.tests, row.installed, session.has(plugin: "compare") {
      Button("Test…", systemImage: "flask") { router.sheet = .strengths(row.id) }
    }
  }
}

/// Liking and disliking a LoRA in Taste.
struct LibraryRating: View {
  @Environment(Session.self) private var session
  let row: LibraryRow
  /// Off where there is only room for what is done most.
  var dislikes = true

  var body: some View {
    if row.group == .loras, row.installed, session.has(plugin: "taste") {
      let liked = session.library.ratings[row.id]
      Button(liked == true ? "Undo Like" : "Like", systemImage: liked == true ? "hand.thumbsup.fill" : "hand.thumbsup") {
        session.library.rate(row.id, true)
      }
      .sensoryFeedback(.impact(weight: .light), trigger: liked)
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
  @Environment(\.openURL) private var openURL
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
        Button("Open Source Page", systemImage: "arrow.up.right.square") { openURL(source) }
      }
    }
  }
}

extension LibraryRow {
  /// Whether its strengths can be compared, which only a picture shows at a glance.
  var tests: Bool { group == .loras && kind == "image" }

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
