import StudioKit
import SwiftUI

/// What an item is and how it was made.
struct DetailsView<Leading: View>: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let item: StoreMedia
  /// Sections of the screen's own, above the item's.
  @ViewBuilder var leading: Leading

  @State private var versions: [StoreMedia] = []

  var body: some View {
    List {
      leading
      if !item.prompt.isEmpty {
        Section(item.kind == "audio" ? "Lyrics & Style" : "Prompt") {
          Text(item.prompt).textSelection(.enabled)
          Button("Copy Prompt", systemImage: "doc.on.doc") { copy(item.prompt) }
        }
      }
      if let negative = item.settings.negative, !negative.isEmpty {
        Section("Negative Prompt") { Text(negative).textSelection(.enabled) }
      }
      if !item.notes.isEmpty { Section("Notes") { Text(item.notes).textSelection(.enabled) } }
      if !item.caption.isEmpty { Section("Caption") { Text(item.caption).textSelection(.enabled) } }
      Section("Model") {
        LabeledContent("Model", value: item.modelName)
        ForEach(item.settings.loras, id: \.name) { lora in
          LabeledContent(item.loraNames[lora.name] ?? lora.name) {
            Text(lora.strength, format: .number.precision(.fractionLength(0...2)))
          }
        }
      }
      if !settings.isEmpty { rows("Settings", settings) }
      rows("File", file)
      if !timing.isEmpty { rows("Time", timing) }
      if versions.count > 1 {
        Section("Versions") {
          ScrollView(.horizontal) {
            HStack(spacing: 6) {
              ForEach(versions) { version in
                Button { router.open(.item(ItemRoute(id: version.id, ids: versions.map(\.id)))) } label: {
                  MediaImage(id: version.shown.id, hash: version.thumbhash, size: CGSize(width: 72, height: 72))
                    .clipShape(.rect(cornerRadius: 8))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(version.label)
              }
            }
          }
          .scrollIndicators(.hidden)
        }
      }
      if !item.tags.isEmpty {
        Section("Tags") { Text(item.tags.joined(separator: ", ")).textSelection(.enabled) }
      }
    }
    .task(id: item.id) {
      versions = []
      versions = (try? await session.send(API.getMediaVersions(id: item.id))) ?? []
    }
  }

  private typealias Fact = (name: String, value: String)

  private func rows(_ title: String, _ facts: [Fact]) -> some View {
    Section(title) {
      ForEach(facts, id: \.name) { LabeledContent($0.name, value: $0.value).monospacedDigit() }
    }
  }

  private var settings: [Fact] {
    let s = item.settings
    let facts: [(String, String?)] = [
      ("Length", item.kind == "audio" ? s.seconds.map { "\($0.formatted()) s" } : nil),
      ("Instructions", s.instructions), ("Voice", s.voice), ("Guidance", s.guidance?.formatted()),
      ("Count", s.count.flatMap { $0 > 1 ? $0.formatted() : nil }), ("Steps", s.steps?.formatted()),
      ("Quality", s.quality?.capitalized), ("Resolution", s.resolution), ("Sampler", s.sampler),
      ("Scheduler", s.scheduler), ("Seed", s.seed.map { String($0) }),
    ]
    return known(facts)
  }

  private var file: [Fact] {
    let shown = item.shown
    return known([
      ("Dimensions", item.kind == "audio" ? nil : "\(shown.width) × \(shown.height)"),
      ("Original Size", shown.id == item.id ? nil : "\(item.width) × \(item.height)"),
      ("Length", item.kind == "image" || item.duration == 0 ? nil : Duration.seconds(item.duration).formatted(.time(pattern: .minuteSecond))),
      ("Frame Rate", item.frameRate.map { "\($0.formatted(.number.precision(.fractionLength(0...2)))) fps" }),
      ("File Name", item.fileName),
      ("File Size", item.fileSize.map { Int64($0).formatted(.byteCount(style: .file)) }),
      ("Type", item.mime.split(separator: "/").last?.uppercased()),
      ("Made", item.made.formatted(date: .abbreviated, time: .shortened)),
    ])
  }

  private var timing: [Fact] {
    guard let timing = item.timing else { return [] }
    func took(_ from: Int?, _ to: Int?) -> String? {
      guard let from, let to, to > from else { return nil }
      return Duration.milliseconds(to - from).formatted(.units(allowed: [.hours, .minutes, .seconds, .milliseconds], width: .narrow, maximumUnitCount: 2))
    }
    return known([
      ("Waited", took(timing.queuedAt, timing.startedAt)), ("Active", took(timing.startedAt, timing.finishedAt)),
      ("Total", took(timing.queuedAt, timing.finishedAt)),
    ])
  }

  private func known(_ facts: [(String, String?)]) -> [Fact] {
    facts.compactMap { name, value in value.flatMap { $0.isEmpty ? nil : (name, $0) } }
  }

  private func copy(_ text: String) {
    #if os(iOS)
      UIPasteboard.general.string = text
    #else
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(text, forType: .string)
    #endif
  }
}

extension DetailsView where Leading == EmptyView {
  init(item: StoreMedia) { self.init(item: item) {} }
}

