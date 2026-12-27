import SwiftUI

struct CharacterRoutes: View {
  let route: Route

  var body: some View {
    if case .character(let id) = route { CharactersView(opening: id).calmed() } else { CharactersView().calmed() }
  }
}
