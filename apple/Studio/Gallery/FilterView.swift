import StudioKit
import SwiftUI

/// The gallery's filters, each choice with how many items it would leave.
struct FilterView: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  @Binding var query: GalleryQuery

  @State private var facets: StoreGalleryFacets?
  @State private var failure: String?

  private static let ranges = [(1, "Today"), (7, "Past Week"), (30, "Past Month"), (365, "Past Year")]

  var body: some View {
    NavigationStack {
      Form {
        Section {
          if query.view.rating == nil {
            Picker("Rating", selection: $query.rating) {
              Text("Any").tag(GalleryQuery.Rating?.none)
              ForEach(GalleryQuery.Rating.allCases) { Text($0.title).tag(Optional($0)) }
            }
          }
          Picker("Viewed", selection: $query.viewed) {
            Text("Any").tag(Bool?.none)
            Text("Unviewed").tag(Optional(false))
            Text("Viewed").tag(Optional(true))
          }
          Picker("Date", selection: $query.days) {
            Text("Any").tag(Int?.none)
            ForEach(Self.ranges, id: \.0) { Text($0.1).tag(Optional($0.0)) }
          }
          if query.kind == .video {
            Picker("Length", selection: $query.length) {
              Text("Any").tag(GalleryQuery.Length?.none)
              ForEach(GalleryQuery.Length.allCases) { Text($0.title).tag(Optional($0)) }
            }
          }
          if facets?.comparisons.isEmpty == false || query.compared != nil {
            Picker("Comparison", selection: $query.compared) {
              Text("Any").tag(Bool?.none)
              Text("Compared").tag(Optional(true))
              Text("Standalone").tag(Optional(false))
            }
          }
          if facets?.hasVersions == true || query.originals {
            Toggle("Originals Only", isOn: $query.originals)
          }
        }
        if let facets {
          Section {
            facet("Family", facets.families, $query.families)
            facet("LoRA", facets.loras, $query.loras)
            facet("Model", facets.models, $query.models)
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
      }
      .formStyle(.grouped)
      .navigationTitle("Filters")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Reset") { query = query.cleared() }.disabled(query.filters == 0)
        }
        ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
      }
      .task(id: query) { await load() }
    }
    .presentationDetents([.medium, .large])
    #if os(macOS)
      .frame(width: 420, height: 520)
    #endif
  }

  @ViewBuilder private func facet(
    _ title: String, _ values: [StoreFacetValue], _ chosen: Binding<[String]>, named name: ((String) -> String)? = nil, more: GalleryQuery? = nil
  ) -> some View {
    if !values.isEmpty || !chosen.wrappedValue.isEmpty {
      NavigationLink {
        FacetView(title: title, values: values, more: more, name: name, chosen: chosen)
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
  @Binding var chosen: [String]
  @State private var search = ""
  @State private var found: [StoreFacetValue]?

  private var shown: [StoreFacetValue] {
    if !search.isEmpty, let found { return found }
    return search.isEmpty ? values : values.filter { label($0).localizedStandardContains(search) }
  }

  var body: some View {
    List(shown, id: \.value) { value in
      Toggle(isOn: on(value.value)) {
        LabeledContent(label(value)) { Text(value.count, format: .number) }
      }
    }
    .navigationTitle(title)
    .searchable(text: $search)
    .overlay { if shown.isEmpty, !search.isEmpty { ContentUnavailableView.search(text: search) } }
    .task(id: search) {
      guard let more, !search.isEmpty else { return found = nil }
      guard (try? await Task.sleep(for: .milliseconds(200))) != nil else { return }
      if let tags = try? await session.send(more.tags(named: search)) { found = tags }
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
  /// What there is to filter by, with the filters already on.
  var facets: StudioRequest<StoreGalleryFacets> {
    API.getGalleryFilters(
      aspect: aspects, chats: view == .chats ? "1" : nil, collection: view.collection,
      comparison: compared.map { $0 ? "compared" : "standalone" }, comparisons: view == .comparisons ? "1" : nil, family: families, folded: view == .runs ? "1" : nil,
      imported: view == .imported ? "1" : nil, kind: kind.rawValue, lora: loras,
      maxDuration: length?.to.map { String($0) }, minDuration: length?.from.map { String($0) }, model: models,
      origin: view.origin.map { [$0] } ?? origins, originals: originals ? "1" : nil,
      q: search.isEmpty ? nil : search, review: reviewing ? "pending" : view == .archived ? "archived" : nil, size: sizes, tag: tags,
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
