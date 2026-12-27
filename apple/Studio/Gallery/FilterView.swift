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
            facet("Origin", query.view.origin == nil ? facets.origins : [], $query.origins)
            facet("Shape", facets.aspects, $query.aspects)
            facet("Size", facets.sizes, $query.sizes)
            facet("Tag", facets.tags, $query.tags)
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

  @ViewBuilder private func facet(_ title: String, _ values: [StoreFacetValue], _ chosen: Binding<[String]>) -> some View {
    if !values.isEmpty || !chosen.wrappedValue.isEmpty {
      NavigationLink {
        FacetView(title: title, values: values, chosen: chosen)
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
  let title: String
  let values: [StoreFacetValue]
  @Binding var chosen: [String]
  @State private var search = ""

  private var shown: [StoreFacetValue] {
    search.isEmpty ? values : values.filter { ($0.label ?? $0.value).localizedStandardContains(search) }
  }

  var body: some View {
    List(shown, id: \.value) { value in
      Toggle(isOn: on(value.value)) {
        LabeledContent(value.label ?? value.value) { Text(value.count, format: .number) }
      }
    }
    .navigationTitle(title)
    .searchable(text: $search)
  }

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
}
