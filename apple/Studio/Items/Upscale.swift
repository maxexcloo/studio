import StudioKit
import SwiftUI

/// An upscale's size, kept on the account as "2x", as the long side it reaches, or as "largest".
nonisolated enum UpscaleSize: Hashable {
  case scale(Int), target(Int), largest

  init(_ key: String?) {
    if key == "largest" {
      self = .largest
    } else if let key, key.hasSuffix("x"), let scale = Int(key.dropLast()) {
      self = .scale(scale)
    } else {
      self = key.flatMap(Int.init).map(Self.target) ?? .scale(4)
    }
  }

  var key: String {
    switch self {
    case .scale(let scale): "\(scale)x"
    case .target(let edge): String(edge)
    case .largest: "largest"
    }
  }

  var title: String {
    switch self {
    case .scale(let scale): "\(scale)×"
    case .target(let edge): edge % 1024 == 0 ? "\(edge / 1024)K" : "\(edge) px"
    case .largest: "Largest"
    }
  }
}

extension QueueUpscaleEngine {
  /// The sizes it makes of an item, smallest first. A clip takes whole scales only, up to its longest side.
  func sizes(for item: StoreMedia) -> [(size: UpscaleSize, width: Int, height: Int)] {
    let width = max(1, item.width)
    let height = max(1, item.height)
    if item.kind == "video" {
      return [2, 4].filter { scales.contains($0) }.map { (.scale($0), $0 * width, $0 * height) }.filter {
        (maxVideoSide == 0 || max($0.1, $0.2) <= maxVideoSide)
          && (videoMultiple == 0 || ($0.1 % videoMultiple == 0 && $0.2 % videoMultiple == 0))
      }
    }
    let long = max(width, height)
    let all: [(size: UpscaleSize, width: Int, height: Int)] =
      [2, 4].map { (.scale($0), $0 * width, $0 * height) }
      + targets.filter { $0 > long }.map { edge in
        let short = max(1, Int((Double(edge) * Double(min(width, height)) / Double(long)).rounded()))
        return (.target(edge), width >= height ? edge : short, width >= height ? short : edge)
      }
    // Radiance restores at the smallest scale that covers the result, which the upscaler must offer.
    return all.filter { made in
      [1, 2, 4].first { $0 * width >= made.width && $0 * height >= made.height }.map(scales.contains) ?? false
    }
  }
}

extension Session {
  /// The upscalers that make something larger of an item, by name.
  func upscalers(for item: StoreMedia) -> [QueueUpscaleEngine] {
    guard item.kind != "audio" else { return [] }
    return catalogue.upscalers
      .filter { item.kind != "video" || ($0.videos && !$0.sizes(for: item).isEmpty) }
      .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  func canUpscale(_ item: StoreMedia) -> Bool {
    item.kind != "audio" && (item.upscaleId != nil || catalogue.upscalers.contains { item.kind != "video" || $0.videos })
  }

  /// Upscales at the size asked for, or the nearest the upscaler makes.
  func upscale(_ items: [StoreMedia], with engine: QueueUpscaleEngine, to size: UpscaleSize) async {
    var made: [StoreJob] = []
    await perform {
      for item in items { made.append(try await send(API.postJobs(body: upscaling(item, with: engine, to: size)))) }
    }
    guard !made.isEmpty else { return }
    began(made.count == 1 ? "Upscaling" : "Upscaling \(made.count) Items", made)
    finished(with: items.map(\.id))
  }

  private func upscaling(_ item: StoreMedia, with engine: QueueUpscaleEngine, to size: UpscaleSize) -> HttpapiJobFormInput {
    let sizes = engine.sizes(for: item)
    let size = sizes.first { $0.size == size }?.size ?? (item.kind == "video" ? sizes.last : sizes.first)?.size ?? .scale(2)
    var request = StoreJobInputInput()
    switch size {
    case .scale(let scale): request.scale = scale
    case .target(let edge): request.target = edge
    case .largest: break
    }
    return HttpapiJobFormInput(kind: "upscale", model: engine.id, parentId: item.id, request: request)
  }

  /// Turns between an item's original and its latest upscale, or makes its first as last chosen.
  func turnUpscale(of item: StoreMedia) async {
    if item.upscaleId != nil { return await show(upscale: nil, of: item) }
    await perform {
      if let latest = try await send(API.getMediaUpscales(id: item.id)).max(by: { $0.id < $1.id }) {
        await show(upscale: latest.id, of: item)
      } else {
        let engines = upscalers(for: item)
        guard let engine = engines.first(where: { $0.id == catalogue.preferences?.upscaleEngine }) ?? engines.first else { return }
        await upscale([item], with: engine, to: UpscaleSize(catalogue.preferences?.upscaleSize))
      }
    }
  }

  /// Shows one of an item's upscales in its place, or its original.
  func show(upscale: Int?, of item: StoreMedia) async {
    await perform { tell(.mediaUpdated(try await send(API.putMediaUpscale(id: item.id, body: HttpapiUpscaleFormInput(upscaleId: upscale))))) }
  }
}

extension Session {
  /// An item's Upscale menu: its upscalers, each running at once, the size they make, and the version shown.
  func upscaleMenu(for item: StoreMedia, versions: [StoreUpscale] = []) -> [MenuGroup] {
    var groups: [MenuGroup] = []
    let engines = upscalers(for: item)
    if engines.isEmpty {
      groups.append(MenuGroup(rows: [MenuRow(title: "Already at the Largest Size", does: .nothing)]))
    } else {
      let size = UpscaleSize(catalogue.preferences?.upscaleSize)
      groups.append(
        MenuGroup(
          title: "Model",
          rows: engines.map { engine in
            .button(engine.name) { [self] in
              catalogue.save(StorePreferencesInput(upscaleEngine: engine.id))
              Task { await upscale([item], with: engine, to: size) }
            }
          }))
      let sizes = (engines.first { $0.id == catalogue.preferences?.upscaleEngine } ?? engines[0]).sizes(for: item)
      // The size that runs is ticked where this item can't be the one last chosen.
      let ticked = sizes.contains { $0.size == size } ? size : (item.kind == "video" ? sizes.last : sizes.first)?.size
      groups.append(
        MenuGroup(
          title: "Size",
          rows: sizes.map { made in
            .choice("\(made.size.title) · \(made.width) × \(made.height)", on: made.size == ticked, stays: true) { [self] in
              catalogue.save(StorePreferencesInput(upscaleSize: made.size.key))
            }
          }))
    }
    if !versions.isEmpty {
      let rows: [MenuRow] =
        versions.map { version in
          .choice("\(version.modelName) · \(version.width) × \(version.height)", on: item.upscaleId == version.id) { [self] in
            Task { await show(upscale: version.id, of: item) }
          }
        } + [.choice("Original", on: item.upscaleId == nil) { [self] in Task { await show(upscale: nil, of: item) } }]
      groups.append(MenuGroup(title: "Show", rows: rows))
      groups.append(MenuGroup(rows: [.button("Compare…", "square.split.2x1") { [self] in router.sheet = .upscales(item.id) }]))
    }
    return groups
  }
}

struct UpscaleMenu: View {
  @Environment(Session.self) private var session
  let item: StoreMedia
  var versions: [StoreUpscale] = []

  var body: some View {
    #if os(macOS)
      MenuButton(title: "Upscale", symbol: "arrow.up.left.and.arrow.down.right") { session.upscaleMenu(for: item, versions: versions) }
    #else
      Menu(.upscale) {
        MenuGroups(groups: session.upscaleMenu(for: item, versions: versions))
      }
    #endif
  }
}
