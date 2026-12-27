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
  /// What iPad's panel works from, new each time something opens it.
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
    case .find(let find): find.full
    default: false
    }
  }

  /// Opens a route on top of where the person is, so going back returns there.
  func open(_ route: Route) {
    self[place].append(route)
  }

  /// Opens a job in Activity, or Activity alone once the job has left it.
  func show(job: Int, in queue: Queue) {
    queue.opening = queue[job]?.id
    sheet = .activity
  }

  /// Opens a route from what stands over the screen, which closes, so going back returns to that screen.
  func leave(for route: Route) {
    sheet = nil
    if self[place].last != route { open(route) }
  }

  /// Opens a route followed from outside the app, in the place it belongs to, on top of what was open there.
  func follow(_ route: Route) {
    sheet = nil
    place = route.place
    // Chat shows one chat at a time beside its list.
    var path = place == .chat ? [] : self[place]
    if route == place.root { path = [] } else if path.last != route { path.append(route) }
    paths[place] = path
    if !opened.contains(place) { followed = (place, path) }
  }

  /// The places shown so far, and where a link led in one before it was.
  @ObservationIgnored private var opened: Set<Place> = []
  @ObservationIgnored private var followed: (place: Place, path: [Route])?

  /// A navigation stack empties its path as it first shows, which would lose the page a link asked for.
  func showed(_ place: Place) {
    opened.insert(place)
    guard let followed, followed.place == place else { return }
    self.followed = nil
    if paths[place] != followed.path { paths[place] = followed.path }
  }
}
