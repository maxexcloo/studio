import Foundation
import StudioKit

/// A search, filters and sort kept under a name.
struct SavedView: Identifiable {
  let id: String
  let name: String
  let count: Int
  let query: GalleryQuery

  init?(_ view: StoreView) {
    guard let data = try? JSONEncoder().encode(view.filters),
      let filters = try? JSONDecoder().decode(StoreGalleryFilterInput.self, from: data)
    else { return nil }
    (id, name, count, query) = (view.id, view.name, view.count, GalleryQuery(filters))
  }

  /// Whether it is what the gallery shows, whatever order Shuffle dealt.
  func shows(_ other: GalleryQuery) -> Bool {
    var query = query
    query.seed = other.seed
    query.upscales = other.upscales
    return query == other
  }
}

extension GalleryQuery {
  init(_ filters: StoreGalleryFilterInput) {
    self.init(kind: filters.kind.flatMap(Kind.init) ?? .image)
    view = filters.uploads == true ? .uploads : filters.imported == true ? .imported : .all
    search = filters.q ?? ""
    sort = filters.sort.flatMap(Sort.init) ?? .newest
    rating = filters.verdict.flatMap(Rating.init)
    viewed = filters.viewed
    days = filters.days
    originals = filters.originals ?? false
    length = Length.allCases.first { ($0.from, $0.to) == (filters.minDuration, filters.maxDuration) }
    compared = filters.comparison.map { $0 == "compared" }
    (models, families, loras) = (filters.models ?? [], filters.families ?? [], filters.loras ?? [])
    (aspects, sizes, origins, tags) = (filters.aspects ?? [], filters.sizes ?? [], filters.origins ?? [], filters.tags ?? [])
  }

  /// What a saved view keeps of it.
  var stored: StoreGalleryFilterInput {
    var filters = StoreGalleryFilterInput()
    filters.kind = kind.rawValue
    filters.q = search.isEmpty ? nil : search
    filters.sort = sort == .newest ? nil : sort.rawValue
    filters.verdict = (view.rating ?? rating)?.rawValue
    filters.viewed = viewed
    filters.days = days
    filters.originals = originals ? true : nil
    filters.uploads = view == .uploads ? true : nil
    filters.imported = view == .imported ? true : nil
    filters.comparison = compared.map { $0 ? "compared" : "standalone" }
    (filters.minDuration, filters.maxDuration) = (length?.from, length?.to)
    (filters.models, filters.families, filters.loras) = (models, families, loras)
    (filters.aspects, filters.sizes, filters.tags) = (aspects, sizes, tags)
    filters.origins = view.origin.map { [$0] } ?? origins
    return filters
  }
}
