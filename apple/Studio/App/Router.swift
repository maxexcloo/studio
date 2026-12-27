import Observation

/// Where each place is, and what is open over it.
@Observable
final class Router {
  var place = Place.gallery
  var paths: [Place: [Route]] = [:]
  var sheet: Sheet?

  /// Opens a route on top of where the person is, so going back returns there.
  func open(_ route: Route) {
    paths[place, default: []].append(route)
  }

  /// Opens a route followed from outside the app, in the place it belongs to.
  func follow(_ route: Route) {
    sheet = nil
    place = route.place
    paths[place] = route == place.root ? [] : [route]
  }
}
