import StudioKit
import SwiftUI

extension StoreAccent {
  /// The accents an account can pick, the system's own first.
  static let offered: [(accent: Self, title: String)] = [
    (.studio, "System"), (.red, "Red"), (.orange, "Orange"), (.green, "Green"), (.teal, "Teal"), (.cyan, "Cyan"),
    (.blue, "Blue"), (.violet, "Violet"), (.grape, "Grape"), (.pink, "Pink"),
  ]

  /// The system's colour of the same name, which follows dark and Increase Contrast; none for Studio's own, so the
  /// device's tint shows.
  var tint: Color? {
    switch rawValue {
    case "red": .red
    case "orange": .orange
    case "green": .green
    case "teal": .teal
    case "cyan": .cyan
    case "blue": .blue
    case "violet": .indigo
    case "grape": .purple
    case "pink": .pink
    default: nil
    }
  }

  /// For what takes a colour rather than the tint around it.
  var color: Color { tint ?? .accentColor }
}

extension View {
  /// Colours the app as the account chose.
  func studioAppearance() -> some View { modifier(Appearing()) }
}

private struct Appearing: ViewModifier {
  @Environment(Session.self) private var session
  // As last seen, so the app opens in its colours before Studio answers.
  @AppStorage("appearance.accent") private var accent = "studio"
  @AppStorage("appearance.scheme") private var scheme = "auto"

  func body(content: Content) -> some View {
    content
      .tint(StoreAccent(rawValue: accent).tint)
      .preferredColorScheme(scheme == "auto" ? nil : scheme == "light" ? .light : .dark)
      .onChange(of: session.catalogue.preferences, initial: true) { _, preferences in
        guard let preferences else { return }
        accent = preferences.appearance?.accent?.rawValue ?? "studio"
        scheme = preferences.appearance?.colourScheme?.rawValue ?? "auto"
      }
  }
}

/// The accent and colour scheme, kept with the account so the web app matches. Themes, density and sizes
/// are the web app's own: here Apple's controls and Dynamic Type set them.
struct AppearanceSettings: View {
  @Environment(Session.self) private var session

  private var appearance: StoreAppearance? { session.catalogue.preferences?.appearance }

  var body: some View {
    Form {
      Section {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 64), spacing: 12)], spacing: 16) {
          ForEach(StoreAccent.offered, id: \.accent) { accent, title in
            swatch(accent, title)
          }
        }
        .padding(.vertical, 8)
      } header: {
        Text("Accent")
      } footer: {
        Text("Colours Create, progress and what is on or chosen. System follows this device, and is Studio's own colour in a browser.")
      }
      Section {
        ColourSchemePicker()
        // Its menu keeps the accent it was made in.
        .id(appearance?.accent)
      } footer: {
        Text("Your account keeps these, so Studio in a browser follows them.")
      }
    }
    .formStyle(.grouped)
    .sensoryFeedback(.selection, trigger: appearance?.accent)
    .navigationTitle("Appearance")
  }

  private func swatch(_ accent: StoreAccent, _ title: String) -> some View {
    let on = (appearance?.accent ?? .studio) == accent
    return Button { session.catalogue.save(accent: accent) } label: {
      VStack(spacing: 6) {
        Circle()
          .fill(accent.color)
          .frame(width: 40, height: 40)
          .overlay { if on { Image(systemName: "checkmark").fontWeight(.bold).foregroundStyle(.white) } }
          .padding(3)
          .overlay { Circle().strokeBorder(on ? accent.color : .clear, lineWidth: 2) }
        Text(title).font(.caption).foregroundStyle(on ? .primary : .secondary)
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(title)
    .accessibilityAddTraits(on ? .isSelected : [])
  }
}

extension Catalogue {
  /// The colour scheme shown. Black is the web app's dark on a black page, which dark already is here.
  var colourScheme: StoreColourScheme {
    let scheme = preferences?.appearance?.colourScheme ?? .auto
    return scheme.rawValue == "black" ? .dark : scheme
  }

  func save(accent: StoreAccent? = nil, scheme: StoreColourScheme? = nil) {
    let appearance = preferences?.appearance
    save(
      StorePreferencesInput(
        appearance: StoreAppearanceInput(
          accent: accent ?? appearance?.accent, colourScheme: scheme ?? appearance?.colourScheme, density: appearance?.density,
          motion: appearance?.motion, preset: appearance?.preset, size: appearance?.size, width: appearance?.width)))
  }
}

struct ColourSchemePicker: View {
  @Environment(Session.self) private var session

  var body: some View {
    Picker("Colour Scheme", selection: Binding { session.catalogue.colourScheme } set: { session.catalogue.save(scheme: $0) }) {
      Text("System").tag(StoreColourScheme.auto)
      Text("Light").tag(StoreColourScheme.light)
      Text("Dark").tag(StoreColourScheme.dark)
    }
  }
}
