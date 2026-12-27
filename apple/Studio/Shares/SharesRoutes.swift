import SwiftUI

struct SharesRoutes: View {
  let route: Route

  var body: some View {
    if case .itemLinks(let id) = route { ItemLinksView(id: id).id(id).calmed() } else { SharesView().calmed() }
  }
}
