import SwiftUI

struct IterateRoutes: View {
  let route: Route

  var body: some View {
    if case .trail(let id) = route { IterateView(open: id).id(id) } else { IterateView() }
  }
}
