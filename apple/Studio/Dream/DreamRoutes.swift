import SwiftUI

struct DreamRoutes: View {
  #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
  #endif
  let route: Route

  var body: some View {
    #if os(iOS)
      // On iPad, Create floats over the corner, so a list ends clear of it.
      screen.safeAreaPadding(.bottom, sizeClass == .regular && route != .dream ? 80 : 0)
    #else
      screen
    #endif
  }

  @ViewBuilder private var screen: some View {
    switch route {
    // The deck keeps its cards' own calmer moves.
    case .dream: DeckScreen()
    default: pages.calmed()
    }
  }

  @ViewBuilder private var pages: some View {
    switch route {
    case .dreamDiscards: DiscardsView()
    case .dreamProjects: ProjectsView()
    case .dreamProject(let id): ProjectView(id: id).id(id)
    case .dreamSuggestions(let project): SuggestionsView(project: project).id(project)
    case .dreamSettings: DreamSettings()
    case .taste: TasteView()
    case .promptRules: PromptRules()
    default: EmptyView()
    }
  }
}
