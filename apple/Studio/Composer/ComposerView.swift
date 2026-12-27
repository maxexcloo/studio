import SwiftUI

struct ComposerView: View {
  let start: ComposerStart

  var body: some View {
    NavigationStack { Unbuilt(title: "Create", symbol: "sparkles") }
  }
}
