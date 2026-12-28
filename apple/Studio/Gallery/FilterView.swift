import StudioKit
import SwiftUI

/// The gallery's order and filters, each choice with how many items it would leave.
struct FilterView: View {
  @Environment(Session.self) private var session
  @Binding var query: GalleryQuery
  /// Whether there are ratings enough to sort by Best.
  var best = false

  @State private var facets: StoreGalleryFacets?
  @State private var failure: String?

  var body: some View {
    NavigationStack {
      Form {
        if !query.reviewing, query.similar.isEmpty {
          Section {
            Picker("Sort By", selection: $query.sorting) {
              ForEach(GalleryQuery.Sort.allCases.filter { $0 != .best || best || query.sort == .best }) { Text($0.title) }
            }
          } footer: {
            if let about = query.sort.about { Text(about) }
          }
        }
        Section {
          if query.view.rating == nil {
            choice("Rating", $query.rating, GalleryQuery.Rating.allCases.map { ($0, $0.title, $0.rawValue) }, facets?.ratings)
          }
          choice("Viewed", $query.viewed, [(false, "Unviewed", "unviewed"), (true, "Viewed", "viewed")], facets?.viewed)
          choice("Date", $query.days, GalleryQuery.ranges, facets?.dates)
          if query.kind == .video {
            choice("Length", $query.length, GalleryQuery.Length.allCases.map { ($0, $0.title, $0.rawValue) }, facets?.lengths)
          }
          if session.has(plugin: "compare"), query.view != .comparisons {
            choice("Comparison", $query.compared, [(true, "Compared", "compared"), (false, "Standalone", "standalone")], facets?.comparisons ?? [])
          }
          if facets?.hasVersions == true || query.originals {
            Toggle("Originals Only", isOn: $query.originals)
          }
        }
        if let facets {
          Section {
            facet("Family", facets.families, $query.families)
            facet("LoRA", facets.loras, $query.loras) { id in
              let family = session.catalogue.loras[id]?.family ?? ""
              return facets.families.first(where: { $0.value == family })?.label ?? family.capitalized
            }
            facet("Model", facets.models, $query.models) { session.catalogue.model($0)?.family ?? "" }
            facet("Origin", query.view.origin == nil ? facets.origins : [], $query.origins, named: StoreMedia.named(origin:))
            facet("Shape", facets.aspects, $query.aspects)
            facet("Size", facets.sizes, $query.sizes)
            facet("Tag", facets.tags, $query.tags, more: facets.moreTags ? query : nil)
          }
        } else if let failure {
          LoadFailure(message: failure, retry: load)
        } else {
          ProgressView().frame(maxWidth: .infinity)
        }
        if query.filters > 0 { Button("Reset Filters") { query = query.cleared() } }
      }
      .formStyle(.grouped)
      .drawerGround()
      .navigationTitle(query.reviewing ? "Filters" : "Sort & Filter")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        CloseButton()
      }
      .task(id: query) { await load() }
    }
    .drawer()
    #if os(macOS)
      .frame(width: 420, height: 520)
    #endif
  }

  /// One choice of a few, leaving out those that would show nothing.
  @ViewBuilder private func choice<Value: Hashable>(
    _ title: String, _ chosen: Binding<Value?>, _ all: [(value: Value, title: String, key: String)], _ counts: [StoreFacetValue]?
  ) -> some View {
    let count = { key in counts?.first(where: { $0.value == key })?.count ?? 0 }
    let shown = all.filter { counts == nil || $0.value == chosen.wrappedValue || count($0.key) > 0 }
    if !shown.isEmpty {
      Picker(title, selection: chosen) {
        Text("Any").tag(Value?.none)
        ForEach(shown, id: \.key) { one in
          Text(counts == nil ? one.title : "\(one.title) · \(count(one.key).formatted())").tag(Optional(one.value))
        }
      }
    }
  }

  @ViewBuilder private func facet(
    _ title: String, _ values: [StoreFacetValue], _ chosen: Binding<[String]>, named name: ((String) -> String)? = nil,
    more: GalleryQuery? = nil, family: ((String) -> String)? = nil
  ) -> some View {
    if !values.isEmpty || !chosen.wrappedValue.isEmpty {
      NavigationLink {
        FacetView(title: title, values: values, more: more, name: name, family: family, chosen: chosen)
      } label: {
        LabeledContent(title) {
          if !chosen.wrappedValue.isEmpty { Text(chosen.wrappedValue.count, format: .number) }
        }
      }
    }
  }

  private func load() async {
    do {
      failure = nil
      facets = try await session.send(query.facets)
    } catch is CancellationError {
    } catch {
      if facets == nil { failure = error.localizedDescription }
    }
  }
}

/// One filter's values, any number of which can be on.
private struct FacetView: View {
  @Environment(Session.self) private var session
  let title: String
  let values: [StoreFacetValue]
  /// The gallery to search in Studio, where it has more of them than were listed.
  let more: GalleryQuery?
  let name: ((String) -> String)?
  /// The family a value belongs to, which heads it.
  let family: ((String) -> String)?
  @Binding var chosen: [String]
  @State private var search = ""
  @State private var found: [StoreFacetValue]?

  private var shown: [StoreFacetValue] {
    if !search.isEmpty, let found { return found }
    return search.isEmpty ? values : values.filter { label($0).localizedStandardContains(search) }
  }

  var body: some View {
    List {
      ForEach(groups, id: \.family) { group in
        Section(group.family) {
          ForEach(group.values, id: \.value) { value in
            Toggle(isOn: on(value.value)) {
              LabeledContent(label(value)) { Text(value.count, format: .number) }
            }
          }
        }
      }
    }
    .drawerGround()
    .navigationTitle(title)
    .searchable(text: $search)
    .overlay { if shown.isEmpty, !search.isEmpty { NoResults(search: search) } }
    .task(id: search) {
      guard let more, !search.isEmpty else { return found = nil }
      guard (try? await Task.sleep(for: .milliseconds(200))) != nil else { return }
      if let tags = try? await session.send(more.tags(named: search)) { found = tags }
    }
  }

  /// By family, A to Z, with Other and Cloud last; without headings where there is only one.
  private var groups: [(family: String, values: [StoreFacetValue])] {
    guard let family else { return [("", shown)] }
    let groups = Dictionary(grouping: shown) { value in
      let name = family(value.value)
      return name.isEmpty ? "Other" : name
    }
    guard groups.count > 1 else { return [("", shown)] }
    let last = ["Other", "Cloud"]
    return groups.map { (family: $0.key, values: $0.value) }.sorted { a, b in
      let (x, y) = (last.firstIndex(of: a.family) ?? -1, last.firstIndex(of: b.family) ?? -1)
      return x == y ? a.family.localizedStandardCompare(b.family) == .orderedAscending : x < y
    }
  }

  private func label(_ value: StoreFacetValue) -> String { name?(value.value) ?? value.label ?? value.value }

  private func on(_ value: String) -> Binding<Bool> {
    Binding { chosen.contains(value) } set: { on in
      if on { chosen.append(value) } else { chosen.removeAll { $0 == value } }
    }
  }
}

extension GalleryQuery {
  /// How far back Date goes, by Studio's names.
  static let ranges: [(value: Int, title: String, key: String)] = [
    (1, "Past Day", "today"), (7, "Past Week", "week"), (30, "Past Month", "month"), (365, "Past Year", "year"),
  ]

  /// What there is to filter by, with the filters already on.
  var facets: StudioRequest<StoreGalleryFacets> {
    API.getGalleryFilters(
      aspect: aspects, chats: view == .chats ? "1" : nil, collection: view.collection,
      comparison: compared.map { $0 ? "compared" : "standalone" }, comparisons: view == .comparisons ? "1" : nil, family: families, folded: view == .runs ? "1" : nil,
      from: days.map { String(Int(Date.now.timeIntervalSince1970 - Double($0) * 86_400) * 1000) },
      imported: view == .imported ? "1" : nil, kind: kind.rawValue, lora: loras,
      maxDuration: length?.to.map { String($0) }, minDuration: length?.from.map { String($0) }, model: models,
      origin: view.origin.map { [$0] } ?? origins, originRef: view.ref, originals: originals ? "1" : nil,
      q: search.isEmpty ? nil : search, review: reviewing ? "pending" : view == .archived ? "archived" : nil,
      set: view.run.map(String.init), size: sizes, tag: tags,
      uploads: view == .uploads ? "1" : nil, upscales: upscales && kind == .image ? "1" : nil, verdict: view.rating?.rawValue ?? rating?.rawValue,
      viewed: viewed.map { $0 ? "true" : "false" })
  }

  /// Its tags by name, most used first.
  func tags(named name: String) -> StudioRequest<[StoreFacetValue]> {
    API.getGalleryTags(
      aspect: aspects, chats: view == .chats ? "1" : nil, collection: view.collection,
      comparison: compared.map { $0 ? "compared" : "standalone" }, comparisons: view == .comparisons ? "1" : nil, family: families,
      folded: view == .runs ? "1" : nil, from: days.map { String(Int(Date.now.timeIntervalSince1970 - Double($0) * 86_400) * 1000) },
      imported: view == .imported ? "1" : nil, kind: kind.rawValue, lora: loras,
      maxDuration: length?.to.map { String($0) }, minDuration: length?.from.map { String($0) }, model: models,
      origin: view.origin.map { [$0] } ?? origins, originRef: view.ref, originals: originals ? "1" : nil,
      q: search.isEmpty ? nil : search, review: reviewing ? "pending" : view == .archived ? "archived" : nil,
      search: name, set: view.run.map(String.init), size: sizes, sort: sort.rawValue, tag: tags, uploads: view == .uploads ? "1" : nil, upscales: upscales && kind == .image ? "1" : nil, verdict: view.rating?.rawValue ?? rating?.rawValue,
      viewed: viewed.map { $0 ? "true" : "false" })
  }

  /// How many it has each day, whichever day it is open at.
  var timeline: StudioRequest<[StoreGalleryPeriod]> {
    API.getGalleryTimeline(
      aspect: aspects, chats: view == .chats ? "1" : nil, collection: view.collection,
      comparison: compared.map { $0 ? "compared" : "standalone" }, comparisons: view == .comparisons ? "1" : nil, family: families,
      folded: view == .runs ? "1" : nil, from: days.map { String(Int(Date.now.timeIntervalSince1970 - Double($0) * 86_400) * 1000) },
      imported: view == .imported ? "1" : nil, kind: kind.rawValue, lora: loras,
      maxDuration: length?.to.map { String($0) }, minDuration: length?.from.map { String($0) }, model: models,
      origin: view.origin.map { [$0] } ?? origins, originRef: view.ref, originals: originals ? "1" : nil, period: "day",
      q: search.isEmpty ? nil : search, review: reviewing ? "pending" : view == .archived ? "archived" : nil,
      set: view.run.map(String.init), size: sizes, sort: sort.rawValue, tag: tags, timeZone: TimeZone.current.identifier,
      uploads: view == .uploads ? "1" : nil, upscales: upscales && kind == .image ? "1" : nil, verdict: view.rating?.rawValue ?? rating?.rawValue,
      viewed: viewed.map { $0 ? "true" : "false" })
  }
}
