import SwiftUI

/// Create over the corner of a wider screen.
struct CreateButton: View {
  @Environment(Router.self) private var router

  var body: some View {
    HStack(spacing: 12) {
      ActivityButton()
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
      if !router.creating {
        Button("Create", systemImage: "sparkles") { router.sheet = .composer(.blank) }
          .fontWeight(.medium)
          .prominent()
      }
    }
    .controlSize(.extraLarge)
  }
}
