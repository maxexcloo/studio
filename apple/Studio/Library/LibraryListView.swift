import StudioKit
import SwiftUI

/// Models or LoRAs, by type and family.
struct LibraryListView: View {
  @Environment(Session.self) private var session
  let group: LibraryRow.Group

  @State private var filter = LibraryFilter()
  @State private var groups: [LibraryGroup] = []
  /// Whether `groups` has been worked out for what is loaded.
  @State private var arranged = false
  @State private var filtering = false

  private var library: Library { session.library }
  private var rows: [LibraryRow] { group == .models ? library.models : library.loras }
  private var title: String { group == .models ? "Models" : "LoRAs" }

  var body: some View {
    List {
      ForEach(groups) { group in
        Section {
          ForEach(group.rows) { LibraryRowView(row: $0) }
        } header: {
          HStack {
            Text(group.title)
            Spacer()
            Text(group.rows.count, format: .number).monospacedDigit()
          }
        }
      }
    }
    .overlay { standIn }
    .navigationTitle(title)
    .searchable(text: $filter.search, placement: .alwaysShown, prompt: "Search \(title)")
    .toolbar { toolbar }
    .sheet(isPresented: $filtering) {
      LibraryFilterView(filter: $filter, choices: LibraryGroup.choices(rows, ratings: library.ratings))
    }
    .task { await library.start() }
    .task(id: Arranging(filter: filter, rows: rows, ratings: library.ratings)) {
      let next = await LibraryGroup.arrange(rows, by: filter, ratings: library.ratings)
      guard !Task.isCancelled else { return }
      if arranged { withAnimation(.snappy) { groups = next } } else { groups = next }
      arranged = library.loaded
    }
    .refreshable { await library.load() }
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
    } else if arranged, groups.isEmpty {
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

  @ToolbarContentBuilder private var toolbar: some ToolbarContent {
    let types = LibraryGroup.types(rows)
    ToolbarItem {
      Menu("Sort & Show", systemImage: "arrow.up.arrow.down") {
        if types.count > 1 {
          Picker("Show", selection: $filter.type) {
            Text("All").tag("")
            ForEach(types, id: \.self) { Text(LibraryGroup.title($0)) }
          }
          .pickerStyle(.inline)
        }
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
    if session.administrator {
      ToolbarItem {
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

/// A model or LoRA in a list.
struct LibraryRowView: View {
  @Environment(Session.self) private var session
  let row: LibraryRow

  var body: some View {
    NavigationLink(value: Route.libraryItem(kind: row.group.rawValue, id: row.id)) {
      HStack(spacing: 12) {
        if row.group == .loras {
          Cover(id: row.cover, symbol: "wand.and.sparkles")
            .frame(width: 56)
            .clipShape(.rect(cornerRadius: 10))
        }
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 6) {
            Text(row.name).font(.body.weight(.medium)).lineLimit(2)
            if session.library.ratings[row.id] == true, row.group == .loras {
              Image(systemName: "hand.thumbsup.fill").font(.caption).foregroundStyle(.tint).accessibilityLabel("Liked")
            }
          }
          if !line.isEmpty { Text(line).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
          if !marks.isEmpty { Text(marks).font(.caption).foregroundStyle(row.alert == nil ? .secondary : Color.orange) }
        }
      }
      .padding(.vertical, 2)
    }
    .contextMenu { LibraryItemMenu(row: row) }
  }

  private var line: String {
    if !row.about.isEmpty { return row.about }
    return row.triggers.isEmpty ? "" : "Trigger: \(row.triggers.joined(separator: ", "))"
  }

  private var marks: String {
    [
      row.alert, row.pinned ? "Pinned" : nil, row.installed ? nil : "Available", row.update.map { "Update: \($0)" },
      row.uncensored ? "Uncensored" : nil, row.review == "Reviewed" || row.review.isEmpty ? nil : row.review,
    ].compactMap(\.self).joined(separator: " · ")
  }
}

/// What can be done with a model or LoRA, the same from its row and its page.
struct LibraryItemMenu: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.openURL) private var openURL
  let row: LibraryRow

  var body: some View {
    Section {
      if row.installed, let start = session.library.draft(row) {
        Button("Use in Composer", systemImage: "sparkles") { router.sheet = .composer(start) }
      }
      if row.tests, session.has(plugin: "compare") {
        Button("Test…", systemImage: "flask") { router.sheet = .strengths(row.id) }
          .disabled(!row.installed)
      }
      if let query = row.gallery {
        Button("Show in Gallery", systemImage: "photo.on.rectangle") { router.open(.gallery(query)) }
      }
    }
    if row.group == .loras, row.installed, session.has(plugin: "taste") {
      let liked = session.library.ratings[row.id]
      Section {
        Button(liked == true ? "Undo Like" : "Like", systemImage: liked == true ? "hand.thumbsup.fill" : "hand.thumbsup") {
          session.library.rate(row.id, true)
        }
        Button(liked == false ? "Undo Dislike" : "Dislike", systemImage: liked == false ? "hand.thumbsdown.fill" : "hand.thumbsdown") {
          session.library.rate(row.id, false)
        }
      }
    }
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
