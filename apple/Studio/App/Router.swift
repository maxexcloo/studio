import Observation

/// Where each place is, and what is open over it.
@Observable
final class Router {
  var place = Place.gallery
  var paths: [Place: [Route]] = [:]
  var sheet: Sheet?

  subscript(place: Place) -> [Route] {
    get { paths[place] ?? [] }
    set { paths[place] = newValue }
  }

  /// Whether an item fills the screen, with its own actions where Create would be.
  var full: Bool { if case .item = self[place].last { true } else { false } }

  /// Opens a route on top of where the person is, so going back returns there.
  func open(_ route: Route) {
    self[place].append(route)
  }

  /// Opens a route followed from outside the app, in the place it belongs to.
  func follow(_ route: Route) {
    sheet = nil
    place = route.place
    paths[place] = route == place.root ? [] : [route]
  }
}
