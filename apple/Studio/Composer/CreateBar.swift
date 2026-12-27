import SwiftUI

/// Create, always in reach above the tab bar, with the work under way beside it.
struct CreateBar: View {
  @Environment(Router.self) private var router

  var body: some View {
    HStack(spacing: 0) {
      Button {
        router.sheet = .composer(.blank)
      } label: {
        Label("Create", systemImage: "sparkles")
          .fontWeight(.medium)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .contentShape(.rect)
      }
      Divider().padding(.vertical, 12)
      ActivityButton().padding(.horizontal, 18)
    }
    .buttonStyle(.plain)
    .foregroundStyle(.tint)
  }
}

/// Create over the corner of a wider screen.
struct CreateButton: View {
  @Environment(Router.self) private var router

  var body: some View {
    HStack(spacing: 12) {
      ActivityButton()
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
      Button("Create", systemImage: "sparkles") { router.sheet = .composer(.blank) }
        .fontWeight(.medium)
        .prominent()
    }
    .controlSize(.extraLarge)
  }
}
