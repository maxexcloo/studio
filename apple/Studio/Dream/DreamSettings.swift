import StudioKit
import SwiftUI

/// What Dream makes and how much. What an administrator set shows without its control.
struct DreamSettings: View {
  @Environment(Session.self) private var session
  @Environment(\.dynamicTypeSize) private var type

  @State private var local: [String: Int] = [:]
  @State private var limits: [String: Int] = [:]
  @State private var saving: Task<Void, Never>?
  @State private var allocating: Task<Void, Never>?

  private var dream: Dream { session.dream }

  var body: some View {
    RemoteView(remote: dream.state) { state in
      Form {
        cards(state)
        daily(state)
        kept(state)
        mix(state)
      }
      .formStyle(.grouped)
    }
    .navigationTitle("Dream")
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
    #endif
  }

  // MARK: Groups

  private func cards(_ state: DreamStateView) -> some View {
    Section("Cards") {
      if state.locked.contains("paused") {
        locked("Dream", state.paused ? "Off" : "On")
      } else {
        Toggle(isOn: Binding { !state.paused } set: { dream.pause(!$0) }) {
          Text("Dream")
          Text("Makes new cards from your projects\(dream.tastes ? " and taste" : "").")
        }
      }
      if state.settings.videos, makesLongClips {
        choice(
          state, "Long Videos", "How often Dream makes a longer clip.", "longClips", \.longClips,
          [("off", "Off"), ("sometimes", "Sometimes"), ("often", "Often")])
      }
      toggle(state, "Make: Images", nil, "images", \.images)
      toggle(state, "Make: Videos", nil, "videos", \.videos)
      if state.settings.videos {
        toggle(state, "Draft Videos First", "Animates pictures on a quick model, then remakes what you like in full.", "draftFirst", \.draftFirst)
      }
      if state.limits.unseenLimit > 0 {
        if session.administrator { toggle(state, "Never Pause", "Keeps making cards, even with many unseen.", "neverPause", \.neverPause) }
        if !state.settings.neverPause {
          let most = state.limits.unseenLimit
          number(state, "Pause After Unseen: Images", "pauseAfterUnseenImages", \.pauseAfterUnseenImages, in: min(50, most)...most, step: min(50, most))
          number(state, "Pause After Unseen: Videos", "pauseAfterUnseenVideos", \.pauseAfterUnseenVideos, in: min(25, most)...most, step: min(25, most))
        }
      }
    }
  }

  private func daily(_ state: DreamStateView) -> some View {
    Section("Daily Limits") {
      limit(state, "Images", "imageLimit", state.allocation.imageLimit, state.limits.imageLimit)
      limit(state, "Videos", "videoLimit", state.allocation.videoLimit, state.limits.videoLimit)
    }
  }

  private func kept(_ state: DreamStateView) -> some View {
    Section("Kept Results") {
      choice(
        state, "Extend Videos To", "Continues a video you keep or like up to this length.", "targetLength", \.length,
        [("0", "Off"), ("-1", "Automatic"), ("20", "20 s"), ("30", "30 s")]) { .number(Double($0) ?? 0) }
      if dream.tastes, session.has(plugin: "civitai") {
        toggle(state, "Learn From Civitai", "Suggests projects from what you save there.", "learnCivitai", \.learnCivitai)
      }
      if dream.tastes, session.has(plugin: "reddit") {
        toggle(state, "Learn From Reddit", "Suggests projects from what you save there.", "learnReddit", \.learnReddit)
      }
      choice(
        state, "Upscale", "Upscales what you keep or like while Studio is idle.", "upscaleKept", \.upscaleKept,
        [("off", "Off"), ("auto", "Automatic"), ("2x", "2×"), ("4x", "4×")])
    }
  }

  private func mix(_ state: DreamStateView) -> some View {
    Section("Mix") {
      if session.has(plugin: "compare") { number(state, "Comparisons", "mixComparisons", \.mixComparisons, in: 0...100, step: 5, unit: "%") }
      number(state, "From Your Gallery", "mixExisting", \.mixExisting, in: 0...100, step: 5, unit: "%")
      number(state, "New Ideas", "mixNew", \.mixNew, in: 0...100, step: 5, unit: "%")
      if state.settings.images {
        toggle(state, "Characters", "Suggests someone new to keep, at most once a day.", "characters", \.characters)
      }
      choice(
        state, "Exploration", "How far ideas stray from your likes.", "exploration", \.exploration,
        [("familiar", "Familiar"), ("balanced", "Balanced"), ("exploratory", "Exploratory")])
    }
  }

  private var makesLongClips: Bool {
    (session.catalogue.models[.video] ?? []).contains { ($0.caps.length?.maxLongFrames ?? 0) > 0 }
  }

  // MARK: Rows

  private func locked(_ title: String, _ value: String) -> some View {
    LabeledContent {
      Label(value, systemImage: "lock").labelStyle(.titleAndIcon)
    } label: {
      Text(title)
      Text("Set by your administrator")
    }
  }

  private func toggle(
    _ state: DreamStateView, _ title: String, _ hint: String?, _ key: String, _ path: WritableKeyPath<DreamPersonal, Bool>
  ) -> some View {
    Group {
      if state.locked.contains(key) {
        locked(title, state.settings[keyPath: path] ? "On" : "Off")
      } else {
        Toggle(isOn: Binding { state.settings[keyPath: path] } set: { on in save([key: .bool(on)]) { $0[keyPath: path] = on } }) {
          Text(title)
          if let hint { Text(hint) }
        }
        .usesDefault(changed: state.settings[keyPath: path] != state.defaults[keyPath: path]) {
          let on = state.defaults[keyPath: path]
          save([key: .bool(on)]) { $0[keyPath: path] = on }
        }
      }
    }
  }

  private func choice(
    _ state: DreamStateView, _ title: String, _ hint: String, _ key: String, _ path: WritableKeyPath<DreamPersonal, String>,
    _ options: [(String, String)], as value: @escaping (String) -> JSONValue = { .string($0) }
  ) -> some View {
    Group {
      let now = state.settings[keyPath: path]
      if state.locked.contains(key) {
        locked(title, options.first { $0.0 == now }?.1 ?? "")
      } else {
        // Large words would leave the choice beside them no room.
        let row = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        row {
          VStack(alignment: .leading, spacing: 2) {
            Text(title)
            Text(hint).font(.subheadline).foregroundStyle(.secondary)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityHidden(true)
          Picker(title, selection: Binding { now } set: { next in save([key: value(next)]) { $0[keyPath: path] = next } }) {
            ForEach(options, id: \.0) { Text($0.1).tag($0.0) }
          }
          .labelsHidden()
          .fixedSize()
          .accessibilityHint(hint)
        }
        .usesDefault(changed: now != state.defaults[keyPath: path]) {
          let next = state.defaults[keyPath: path]
          save([key: value(next)]) { $0[keyPath: path] = next }
        }
      }
    }
  }

  private func number(
    _ state: DreamStateView, _ title: String, _ key: String, _ path: WritableKeyPath<DreamPersonal, Int>, in range: ClosedRange<Int>,
    step: Int, unit: String = ""
  ) -> some View {
    Group {
      let now = local[key] ?? state.settings[keyPath: path]
      if state.locked.contains(key) {
        locked(title, "\(now)\(unit)")
      } else {
        SliderRow(title: title, value: now, range: range, step: step, text: "\(now)\(unit)") { slide(state, key, $0) }
          .usesDefault(changed: now != (usual(state)[key] ?? state.defaults[keyPath: path])) {
            saving?.cancel()
            local = [:]
            // The mix's shares add up to 100, so they go back together.
            let mix = usual(state)
            let next = mix[key] == nil ? [key: state.defaults[keyPath: path]] : mix
            save(next.mapValues { .number(Double($0)) }) { settings in
              for (key, path) in Self.numbers { if let value = next[key] { settings[keyPath: path] = value } }
            }
          }
      }
    }
  }

  private func limit(_ state: DreamStateView, _ title: String, _ key: String, _ own: Int?, _ most: Int) -> some View {
    let now = limits[key] ?? own ?? most
    return SliderRow(title: title, value: now, range: 0...max(1, most), step: 1, text: "\(now) a day") { value in
      limits[key] = value
      allocating?.cancel()
      allocating = Task {
        guard (try? await Task.sleep(for: .milliseconds(400))) != nil else { return }
        allocate(limits["imageLimit"] ?? state.allocation.imageLimit, limits["videoLimit"] ?? state.allocation.videoLimit)
        limits = [:]
      }
    }
    .usesDefault(changed: now != most) {
      allocating?.cancel()
      limits = [:]
      allocate(key == "imageLimit" ? nil : state.allocation.imageLimit, key == "videoLimit" ? nil : state.allocation.videoLimit)
    }
  }

  // MARK: Saving

  private static let mix: [(String, WritableKeyPath<DreamPersonal, Int>)] = [
    ("mixComparisons", \.mixComparisons), ("mixExisting", \.mixExisting), ("mixNew", \.mixNew),
  ]

  private static let numbers = mix + [
    ("pauseAfterUnseenImages", \.pauseAfterUnseenImages), ("pauseAfterUnseenVideos", \.pauseAfterUnseenVideos),
  ]

  /// The mix's usual shares. With Compare off its own stays as it was, and the rest share what that leaves.
  private func usual(_ state: DreamStateView) -> [String: Int] {
    let shares = Self.mix.map { (key: $0.0, value: state.defaults[keyPath: $0.1]) }
    if session.has(plugin: "compare") { return Dictionary(uniqueKeysWithValues: shares.map { ($0.key, $0.value) }) }
    let left = 100 - (local["mixComparisons"] ?? state.settings.mixComparisons)
    return Self.share(left, among: shares.filter { $0.key != "mixComparisons" })
  }

  /// Moves a slider, sharing what is left of the mix among its others, and saves once it rests.
  private func slide(_ state: DreamStateView, _ key: String, _ value: Int) {
    local[key] = value
    let shares = Self.mix.filter { $0.0 != "mixComparisons" || session.has(plugin: "compare") }
    if shares.contains(where: { $0.0 == key }) {
      let others = shares.filter { $0.0 != key }
      local.merge(Self.share(100 - value, among: others.map { ($0.0, local[$0.0] ?? state.settings[keyPath: $0.1]) })) { $1 }
      if shares.count < Self.mix.count { local["mixComparisons"] = 0 }
    }
    saving?.cancel()
    saving = Task {
      guard (try? await Task.sleep(for: .milliseconds(400))) != nil else { return }
      let changed = local
      save(changed.mapValues { .number(Double($0)) }) { settings in
        for (key, path) in Self.numbers { if let value = changed[key] { settings[keyPath: path] = value } }
      }
      local = [:]
    }
  }

  /// Splits what is left between shares, in proportion to what they were.
  static func share(_ left: Int, among others: [(key: String, value: Int)]) -> [String: Int] {
    guard let first = others.first else { return [:] }
    guard others.count > 1 else { return [first.key: left] }
    let both = others[0].value + others[1].value
    let part = Int((both > 0 ? Double(left * first.value) / Double(both) : Double(left) / 2).rounded())
    return [first.key: part, others[1].key: left - part]
  }

  private func save(_ patch: [String: JSONValue], _ edit: @escaping (inout DreamPersonal) -> Void) {
    dream.change(dream.state) { edit(&$0.settings) } sending: { _ = try await $0.send(API.putDreamSettings(body: patch)) }
  }

  private func allocate(_ image: Int?, _ video: Int?) {
    dream.change(dream.state) {
      $0.allocation.imageLimit = image
      $0.allocation.videoLimit = video
    } sending: {
      _ = try await $0.send(API.putDreamAllocation(body: DreamAllocationInput(imageLimit: image, videoLimit: video)))
    }
  }
}

extension DreamPersonal {
  /// The length kept videos are extended to, as a choice.
  fileprivate var length: String {
    get { String(targetLength) }
    set { targetLength = Int(newValue) ?? 0 }
  }
}

private struct SliderRow: View {
  let title: String
  let value: Int
  let range: ClosedRange<Int>
  let step: Int
  let text: String
  let change: (Int) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      LabeledContent(title) { Text(text).monospacedDigit() }
      Slider(
        value: Binding { Double(min(range.upperBound, max(range.lowerBound, value))) } set: { next in
          let next = Int(next.rounded())
          if next != value { change(next) }
        }, in: Double(range.lowerBound)...Double(range.upperBound), step: Double(max(1, step))
      ) { Text(title) }
      .labelsHidden()
      .accessibilityValue(text)
    }
  }
}

extension View {
  /// Offers a changed setting's default beneath it, and by swipe or menu.
  func usesDefault(changed: Bool, _ reset: @escaping () -> Void) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      self
      if changed { Button("Use Default", action: reset).buttonStyle(.borderless).font(.subheadline) }
    }
    .swipeActions { if changed { Button("Use Default", systemImage: "arrow.uturn.backward", action: reset) } }
      .contextMenu { if changed { Button("Use Default", systemImage: "arrow.uturn.backward", action: reset) } }
  }
}
