import SwiftUI

struct CompareRoutes: View {
  @Environment(Session.self) private var session
  let route: Route

  var body: some View {
    switch route {
    case .comparisons: ComparisonsView()
    case .comparison(let id): CompareView(id: id, session: session).id(id)
    default: EmptyView()
    }
  }
}
