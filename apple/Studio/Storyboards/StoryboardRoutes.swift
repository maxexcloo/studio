import SwiftUI

struct StoryboardRoutes: View {
  let route: Route

  var body: some View {
    switch route {
    case .storyboards: StoryboardsView()
    case .storyboard(let id): StoryboardView(id: id)
    default: EmptyView()
    }
  }
}
