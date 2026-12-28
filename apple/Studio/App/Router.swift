import Foundation
import Observation

/// Where each place is, and what is open over it.
@Observable
final class Router {
  var place = Place.gallery
  var paths: [Place: [Route]] = [:]
  /// What is open over the screen. A sheet opened from another takes its place, and gives it back once closed.
  var sheet: Sheet? {
    didSet {
      if let sheet, elsewhere?(sheet) == true { return close() }
      guard sheet != oldValue else { return }
      if sheet == nil {
        if let last = beneath.popLast() { restore(last) }
      } else if let oldValue, !restoring {
        beneath.removeAll { $0 == sheet }
        beneath.append(oldValue)
      }
    }
  }
  /// The sheets others took the place of, the last on top.
  @ObservationIgnored private var beneath: [Sheet] = []
  @ObservationIgnored private var restoring = false

  private func restore(_ last: Sheet) {
    restoring = true
    sheet = last
    restoring = false
  }

  /// Closes every sheet, to show the screen itself.
  func close() {
    beneath = []
    if sheet != nil { sheet = nil }
  }

  /// Opens what has somewhere better than a sheet: a window on the Mac, a panel on iPad.
  @ObservationIgnored var elsewhere: ((Sheet) -> Bool)? {
    didSet { if let sheet { self.sheet = sheet } }
  }
  /// Whether Create stands beside the screen, as it does on iPad.
  var creating = false
  /// What iPad's panel works from, new each time something opens it.
  var composing = (id: UUID(), start: ComposerStart.blank)

  /// Whether a sidebar shows, with rows for what is otherwise reached from Gallery.
  @ObservationIgnored var sidebar = false
  /// Whether Library opens from Gallery, as iPhone's bar has room for four places beside Create.
  var folded = false
  /// Whether its window shows one item and what is opened from it, without places to change between.
  @ObservationIgnored let single: Bool
  /// Brings its window to the front, as Activity and Create open things there from windows of their own on the Mac.
  @ObservationIgnored var raise: () -> Void = {}

  init(single: Bool = false) { self.single = single }

  subscript(place: Place) -> [Route] {
    get { paths[place] ?? [] }
    set { paths[place] = newValue }
  }

  /// Set by a screen that fills the display while it does, such as Dream's Full Screen.
  var immersed = false
  /// Where Import is asked to bring something in from.
  var importing: ImportSource?

  /// Whether something fills the screen, with its own actions where Create would be.
  var full: Bool {
    if immersed { return true }
    return switch self[place].last {
    case .item, .review, .chat, .newChat, .characters, .comparison, .trail, .web: true
    case .find(let find): find.full
    default: false
    }
  }

  /// Whether what is open in a place takes the tab bar's room. The tabs ask, not the page: one that hides them
  /// itself keeps them away until it has wholly closed.
  func coversTabs(in place: Place, beside: Bool) -> Bool {
    // Iterate beside its list on iPad only takes Create's room.
    if immersed, place == self.place, !beside || place != .iterate { return true }
    return switch self[place].last {
    case .item, .review, .comparison, .trail, .web, .find(.post): true
    case .chat, .newChat: !beside
    case .find(let find): find.full
    default: false
    }
  }

  /// Opens a route on top of where the person is, so going back returns there.
  func open(_ route: Route) {
    self[place].append(route)
    raise()
  }

  /// Whether there is a screen to go back to. Beside its list, the open chat is Chat's first.
  var deep: Bool { self[place].count > (sidebar && place == .chat ? 1 : 0) }

  func back() { if deep { self[place].removeLast() } }

  /// Turns to a place, or in a window of one item opens it there.
  func go(_ place: Place) {
    if single || (folded && place == .library) { leave(for: place.root) } else { self.place = place }
  }

  /// Opens a job in Activity, or Activity alone once the job has left it.
  func show(job: Int, in queue: Queue) {
    queue.opening = queue[job]?.id
    sheet = .activity
  }

  /// Opens a route from what stands over the screen, which closes, so going back returns to that screen.
  func leave(for route: Route) {
    close()
    if self[place].last != route { open(route) }
  }

  /// Opens a route followed from outside the app, in the place it belongs to, on top of what was open there.
  func follow(_ route: Route) {
    if single { return leave(for: route) }
    close()
    place = sidebar ? route.row ?? route.place : folded && route.place == .library ? .gallery : route.place
    // Chat shows one chat at a time beside its list.
    var path = place == .chat ? [] : self[place]
    if route == place.root { path = [] } else if path.last != route { path.append(route) }
    paths[place] = path
    if !opened.contains(place) { followed = (place, path) }
    raise()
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
