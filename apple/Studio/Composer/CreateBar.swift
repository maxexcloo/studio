import SwiftUI

/// Create, always in reach above the tab bar, with the work under way beside it.
struct CreateBar: View {
  @Environment(Session.self) private var session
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
      if session.composer.ran {
        Divider().padding(.vertical, 12)
        Button { Task { await session.composer.generate(reviewing: false) } } label: {
          Image(systemName: "arrow.clockwise").fontWeight(.medium).padding(.horizontal, 18).frame(maxHeight: .infinity).contentShape(.rect)
        }
        .disabled(session.composer.sending || session.composer.blocker != nil)
        .accessibilityLabel("Run Again")
      }
      Divider().padding(.vertical, 12)
      ActivityButton().padding(.horizontal, 18)
    }
    .buttonStyle(.plain)
    .foregroundStyle(.tint)
    // The bar keeps its height, so its words stop where they still fit.
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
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
      if !router.creating {
        Button("Create", systemImage: "sparkles") { router.sheet = .composer(.blank) }
          .fontWeight(.medium)
          .prominent()
      }
    }
    .controlSize(.extraLarge)
  }
}
