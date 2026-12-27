import SwiftUI

struct DreamRoutes: View {
  let route: Route

  var body: some View {
    switch route {
    case .dream: DeckScreen()
    case .dreamDiscards: DiscardsView()
    case .dreamProjects: ProjectsView()
    case .dreamProject(let id): ProjectView(id: id)
    case .dreamSuggestions(let project): SuggestionsView(project: project)
    case .dreamSettings: DreamSettings()
    case .taste: TasteView()
    case .promptRules: PromptRules()
    default: EmptyView()
    }
  }
}
