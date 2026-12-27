import SwiftUI

struct LibraryRoutes: View {
  let route: Route

  var body: some View { screen.calmed() }

  @ViewBuilder private var screen: some View {
    switch route {
    case .libraryList(.stacks): StacksView()
    case .libraryList(let list): LibraryListView(group: list == .models ? .models : .loras)
    case .libraryItem(let kind, let id): LibraryItemView(group: kind == "loras" ? .loras : .models, id: id)
    default: LibraryView()
    }
  }
}
