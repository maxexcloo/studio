import StudioKit
import SwiftUI

extension StoreAccent {
  /// The accents Studio offers, its own first.
  static let offered: [(accent: Self, title: String)] = [
    (.studio, "Studio"), (.red, "Red"), (.orange, "Orange"), (.green, "Green"), (.teal, "Teal"), (.cyan, "Cyan"),
    (.blue, "Blue"), (.violet, "Violet"), (.grape, "Grape"), (.pink, "Pink"),
  ]

  /// The web app's colour of the same name.
  var color: Color {
    switch rawValue {
    case "red": Color(hex: 0xff6b6b)
    case "orange": Color(hex: 0xff922b)
    case "green": Color(hex: 0x51cf66)
    case "teal": Color(hex: 0x20c997)
    case "cyan": Color(hex: 0x22c4dd)
    case "blue": Color(hex: 0x4dabf7)
    case "violet": Color(hex: 0x9b87ff)
    case "grape": Color(hex: 0xd17ff0)
    case "pink": Color(hex: 0xf783ac)
    default: Color("AccentColor")
    }
  }

  /// The colour behind white text, which the accent itself is too bright for.
  var fill: Color {
    Self.offered.dropFirst().contains { $0.accent == self } ? color.mix(with: .black, by: 0.42) : Color("AccentFill")
  }
}

extension Color {
  fileprivate nonisolated init(hex: Int) {
    self.init(red: Double(hex >> 16 & 0xff) / 255, green: Double(hex >> 8 & 0xff) / 255, blue: Double(hex & 0xff) / 255)
  }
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
      .tint(StoreAccent(rawValue: accent).color)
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
        Text("Colours Create, progress and what is on or chosen.")
      }
      Section {
        ColourSchemePicker()
        // Its menu keeps the accent it was made in.
        .id(appearance?.accent)
      } footer: {
        Text("Your account keeps these, so Studio in a browser matches.")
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
