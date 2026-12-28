import StudioKit
import SwiftUI

/// The draft's LoRAs, each with its strength and trigger words.
struct LoraSection: View {
  @Environment(Session.self) private var session
  @Bindable var composer: Composer
  @Binding var sheet: ComposerSheet?

  var body: some View {
    let on = composer.enabledLoras
    let full = on >= Composer.mostLoras
    Section {
      ForEach($composer.draft.loras) { $lora in
        LoraRow(lora: $lora, model: composer.model?.id ?? "", full: full) {
          sheet = .replace(lora: lora.name)
        } remove: {
          composer.draft.loras.removeAll { $0.name == lora.name }
        }
      }
      .onDelete { composer.draft.loras.remove(atOffsets: $0) }
      .onMove { composer.draft.loras.move(fromOffsets: $0, toOffset: $1) }
      Button("Add LoRA…", systemImage: "plus") { sheet = .loras }
    } header: {
      HStack(spacing: 16) {
        Text(on > 0 ? "LoRAs · \(on)" : "LoRAs")
        Spacer()
        if !composer.draft.loras.isEmpty {
          Button(on > 0 ? "All Off" : "All On") { composer.enableLoras(on == 0) }
          Button("Clear") { composer.clearLoras() }.accessibilityLabel("Clear LoRAs")
        }
      }
      .buttonStyle(.borderless)
    } footer: {
      if composer.loraCrowd {
        Text("Too many LoRAs for this model at full strength. Each may look weaker.")
      } else if full {
        Text("A run takes up to \(Composer.mostLoras) LoRAs.")
      }
    }
    .task(id: composer.model?.id) {
      if let id = composer.model?.id, !composer.draft.loras.isEmpty { _ = try? await session.catalogue.loras(for: id) }
    }
  }
}

private struct LoraRow: View {
  @Environment(Session.self) private var session
  @Binding var lora: Draft.Lora
  let model: String
  /// As many are on as a run takes.
  let full: Bool
  let replace: () -> Void
  let remove: () -> Void

  private static let usual = -2.0...2.0

  @State private var unfolded = false

  var body: some View {
    let info = session.catalogue.loras[lora.name]
    let fits = session.catalogue.known(for: model).map { $0.contains(lora.name) } ?? true
    let name = info?.name ?? lora.name
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 4) {
        Button("Details of \(name)", systemImage: "chevron.right") { withMotion { unfolded.toggle() } }
          .labelStyle(.iconOnly)
          .font(.footnote.weight(.semibold))
          .rotationEffect(.degrees(unfolded ? 90 : 0))
          .hitArea()
          .buttonStyle(.borderless)
          .accessibilityValue(unfolded ? "Expanded" : "Collapsed")
        Toggle(name, isOn: $lora.enabled).disabled(!lora.enabled && full)
      }
      if !fits {
        Text("Doesn't fit this model, so it waits.").font(.footnote).foregroundStyle(.secondary)
      } else if lora.enabled {
        strength(info)
        if info != nil, info?.range == nil, info?.slider == nil, !(0...1.5).contains(lora.strength) {
          Text("Strengths outside 0–1.5 often break the picture.").font(.footnote).foregroundStyle(.orange)
        }
      }
      if unfolded { details(info, name, fits: fits) }
    }
  }

  @ViewBuilder private func details(_ info: LoraInfo?, _ name: String, fits: Bool) -> some View {
    if let summary = info?.summary, !summary.isEmpty { Text(summary).font(.footnote).foregroundStyle(.secondary) }
    if lora.enabled, fits {
      if let range = info?.range, info?.slider == nil {
        Text("Suggested \(range.lowerBound.formatted())–\(range.upperBound.formatted())").font(.footnote).foregroundStyle(.secondary)
      }
      if let words = info?.triggers, !words.isEmpty, info?.slider == nil { triggers(words) }
    }
    FlowLayout(spacing: 16) {
      Button("Replace…", action: replace).accessibilityLabel("Replace \(name)")
      if lora.enabled, fits, let info, abs(info.strength - lora.strength) > 0.001 { Button("Default Strength") { lora.strength = info.strength } }
      if let source = info?.source { Link("Source", destination: source) }
      Button("Remove", role: .destructive, action: remove).accessibilityLabel("Remove \(name)")
    }
    .buttonStyle(.borderless)
    .font(.footnote)
  }

  private func strength(_ info: LoraInfo?) -> some View {
    let range = info?.range ?? Self.usual
    return HStack {
      if let words = info?.slider { Text(words.negative).font(.caption).foregroundStyle(.secondary) }
      // Rounded here, as a step this fine draws a crowd of ticks. One set beyond the range keeps its place.
      Slider(
        value: Binding { lora.strength } set: { lora.strength = ($0 * 20).rounded() / 20 },
        in: min(range.lowerBound, lora.strength)...max(range.upperBound, lora.strength)
      ) { Text("Strength") }
        .labelsHidden()
      if let words = info?.slider { Text(words.positive).font(.caption).foregroundStyle(.secondary) }
      NumberField(title: "Strength", value: $lora.strength, range: min(range.lowerBound, Self.usual.lowerBound)...max(range.upperBound, Self.usual.upperBound), digits: 2)
        .font(.callout)
    }
  }

  private func triggers(_ words: [String]) -> some View {
    ScrollView(.horizontal) {
      HStack(spacing: 6) {
        ForEach(words, id: \.self) { word in
          let on = lora.triggers?.contains(word) ?? true
          Button(word) {
            var next = lora.triggers ?? words
            if on { next.removeAll { $0 == word } } else { next.append(word) }
            lora.triggers = next.count == words.count ? nil : next
          }
          .chip(on: on)
          .accessibilityAddTraits(on ? .isSelected : [])
        }
      }
      .controlSize(.small)
    }
    .scrollIndicators(.hidden)
  }
}
