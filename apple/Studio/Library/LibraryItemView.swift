import StudioKit
import SwiftUI

/// A model or LoRA's own page: what it is, how it is used and what it has made.
struct LibraryItemView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.horizontalSizeClass) private var width
  @Environment(\.dynamicTypeSize) private var type
  let group: LibraryRow.Group
  let id: String

  private var library: Library { session.library }

  var body: some View {
    Group {
      if let row = library.row(group, id) {
        page(row)
      } else if library.loaded {
        ContentUnavailableView(
          group == .models ? "Model Not Found" : "LoRA Not Found", systemImage: group == .models ? "cube" : "wand.and.sparkles",
          description: Text("It is no longer in the Library."))
      } else if let problem = library.problem {
        LoadFailure(message: problem) { await library.load() }
      } else {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
    #endif
    .task { await library.start() }
  }

  private func page(_ row: LibraryRow) -> some View {
    Form {
      Section { heading(row) }
      if let query = row.gallery { RecentResults(query: query) }
      if !row.triggers.isEmpty {
        Section("Trigger Words") {
          Text(row.triggers.joined(separator: ", ")).textSelection(.enabled)
          Button("Copy Trigger Words", systemImage: "doc.on.doc") { Pasteboard.copy(row.triggers.joined(separator: ", ")) }
        }
      }
      Section("Details") {
        LabeledContent("Type", value: row.type)
        if row.family != "Other" { LabeledContent("Family", value: row.family) }
        if !row.status.isEmpty { LabeledContent("Status", value: row.status) }
        ForEach(row.facts, id: \.self) { LabeledContent($0.name, value: $0.value) }
        ForEach(row.usage, id: \.self) { LabeledContent($0.name, value: $0.value) }
        if row.version > 0 {
          LabeledContent("Version", value: row.version.formatted())
          LabeledContent("Updated") {
            Text(Date(timeIntervalSince1970: Double(row.savedAt) / 1000), format: .dateTime.day().month().year())
          }
        }
        if !row.review.isEmpty { LabeledContent("Review", value: row.review) }
      }
      if let guide = row.guide, !guide.text.trimmed.isEmpty {
        Section(guide.name.isEmpty ? "Guide" : "Guide · \(guide.name)") {
          Text(guide.text.trimmed).textSelection(.enabled)
        }
      }
      if session.administrator {
        Section {
          NavigationLink(value: Route.web(group == .models ? .models : .loras)) {
            Label("Manage in Administration", systemImage: "gearshape")
          }
        }
      }
    }
    .formStyle(.grouped)
    // Here rather than on its section, which isn't there until something has loaded.
    .task(id: row.gallery) { if let query = row.gallery { await session.list(query).load() } }
    .navigationTitle(row.name)
  }

  private func heading(_ row: LibraryRow) -> some View {
    VStack(alignment: .leading, spacing: 14) {
      let beside = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(alignment: .top, spacing: 16))
      beside {
        if row.group == .loras, row.cover != nil {
          Cover(id: row.cover)
            .frame(width: width == .compact ? 104 : 160)
            .clipShape(.rect(cornerRadius: 14))
        }
        VStack(alignment: .leading, spacing: 6) {
          Text(row.name).font(.title2.bold()).accessibilityAddTraits(.isHeader)
          if row.name != row.id, session.administrator { Text(row.id).font(.caption).foregroundStyle(.secondary) }
          if !row.about.isEmpty { Text(row.about).foregroundStyle(.secondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true) }
          if let alert = row.alert { Label(alert, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
          if row.uncensored { Text("Uncensored").font(.caption).foregroundStyle(.secondary) }
        }
      }
      ViewThatFits(in: .horizontal) {
        HStack { actions(row) }
        VStack(alignment: .leading, spacing: 10) { actions(row) }
      }
    }
    .padding(.vertical, 4)
  }

  @ViewBuilder private func actions(_ row: LibraryRow) -> some View {
    if row.installed, row.kind != nil {
      Button("Use in Composer") { if let start = library.draft(row) { router.sheet = .composer(start) } }
        .buttonStyle(.borderedProminent)
        .fixedSize()
    }
    ViewThatFits(in: .horizontal) {
      HStack { more(row) }
      VStack(alignment: .leading) { more(row) }
    }
    .buttonStyle(.bordered)
  }

  @ViewBuilder private func more(_ row: LibraryRow) -> some View {
    if row.tests, row.installed, session.has(plugin: "compare") {
      Button("Test…") { router.sheet = .strengths(row.id) }.fixedSize()
    }
    LibraryRating(row: row).labelStyle(.iconOnly)
    if let source = row.source {
      Link(destination: source) { Label("Source", systemImage: "arrow.up.right.square") }
        .labelStyle(.titleOnly)
        .fixedSize()
        .accessibilityHint("Opens its page on the web.")
    }
  }
}

/// The newest things a model or LoRA made, in a row that opens them.
private struct RecentResults: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.zoomSpace) private var space
  let query: GalleryQuery

  private var list: MediaList { session.list(query) }

  var body: some View {
    Group {
      if !list.items.isEmpty {
        Section {
          ScrollView(.horizontal) {
            LazyHStack(spacing: 6) {
              ForEach(list.items.prefix(24)) { item in
                Button { router.open(.item(ItemRoute(id: item.id, among: query))) } label: {
                  MediaTile(item: item, size: CGSize(width: 104, height: 104)).equatable()
                    .clipShape(.rect(cornerRadius: 8))
                }
                .buttonStyle(.plain)
                .opensViewer(item.id, in: space)
              }
            }
            .frame(height: 104)
          }
          .scrollIndicators(.hidden)
          Button("Show in Gallery", systemImage: "photo.on.rectangle") { router.open(.gallery(query)) }
        } header: {
          Text("Recent Results")
        }
      }
    }
  }
}
