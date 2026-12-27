import SwiftUI

struct GalleryRoutes: View {
  let route: Route

  var body: some View {
    switch route {
    case .gallery(let query): GalleryView(query: query).id(query)
    case .review(let query): ReviewView(query: query).id(query)
    // A link followed while an item is open takes its place in the stack, which would keep the old one's page.
    case .item(let item): ViewerView(route: item).id(item)
    default: EmptyView()
    }
  }
}

extension EnvironmentValues {
  /// Where tiles and the viewer meet as one opens into the other.
  @Entry var zoomSpace: Namespace.ID?
}

extension View {
  /// Marks a tile the viewer opens out of, and closes back into.
  @ViewBuilder func opensViewer(_ id: Int, in space: Namespace.ID?) -> some View {
    #if os(iOS)
      if let space { matchedTransitionSource(id: id, in: space) } else { self }
    #else
      self
    #endif
  }
}
