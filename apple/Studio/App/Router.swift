import Foundation
import Observation

/// Where each place is, and what is open over it.
@Observable
final class Router {
  var place = Place.gallery
  var paths: [Place: [Route]] = [:]
  var sheet: Sheet? { didSet { if let sheet, elsewhere?(sheet) == true { self.sheet = nil } } }
  /// Opens what has somewhere better than a sheet: a window on the Mac, a panel on iPad.
  @ObservationIgnored var elsewhere: ((Sheet) -> Bool)? {
    didSet { if let sheet { self.sheet = sheet } }
  }
  /// Whether Create stands beside the screen, as it does on iPad.
  var creating = false
  /// What the Mac's Create window or iPad's panel works from, new each time something opens it.
  var composing = (id: UUID(), start: ComposerStart.blank)

  subscript(place: Place) -> [Route] {
    get { paths[place] ?? [] }
    set { paths[place] = newValue }
  }

  /// Set by a screen that fills the display while it does, such as Dream's Full Screen.
  var immersed = false

  /// Whether something fills the screen, with its own actions where Create would be.
  var full: Bool {
    if immersed { return true }
    return switch self[place].last {
    case .item, .chat, .newChat, .characters, .comparison, .trail: true
    default: false
    }
  }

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
