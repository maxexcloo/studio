import AppIntents
import Observation

/// A link something outside the app's own screens asked it to open, held until a window can.
@Observable @MainActor
final class Inbox {
  static let shared = Inbox()
  var link: URL?
}

/// Opens Create, from Control Centre, the Action button, a widget or Shortcuts.
struct OpenCreate: AppIntent {
  static let title: LocalizedStringResource = "Open Create"
  static let description = IntentDescription("Opens Studio ready to make something.")
  static let supportedModes: IntentModes = .foreground

  func perform() async throws -> some IntentResult {
    await MainActor.run { Inbox.shared.link = URL(string: "studio://create") }
    return .result()
  }
}
