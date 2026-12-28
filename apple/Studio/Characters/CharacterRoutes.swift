import SwiftUI

struct CharacterRoutes: View {
  let route: Route

  var body: some View {
    if case .character(let id) = route { CharacterPage(id: id).calmed() } else { CharactersView().calmed() }
  }
}
