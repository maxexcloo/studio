import SwiftUI

/// Create, always in reach above the tab bar.
struct CreateBar: View {
  @Environment(Router.self) private var router

  var body: some View {
    Button {
      router.sheet = .composer(.blank)
    } label: {
      Label("Create", systemImage: "sparkles")
        .fontWeight(.medium)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .foregroundStyle(.tint)
  }
}

/// Create over the corner of a wider screen.
struct CreateButton: View {
  @Environment(Router.self) private var router

  var body: some View {
    Button("Create", systemImage: "sparkles") { router.sheet = .composer(.blank) }
      .fontWeight(.medium)
      .buttonStyle(.glassProminent)
      .controlSize(.extraLarge)
  }
}
