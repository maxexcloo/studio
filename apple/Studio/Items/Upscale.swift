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
  func upscale(_ item: StoreMedia, with engine: QueueUpscaleEngine, to size: UpscaleSize) async {
    let sizes = engine.sizes(for: item)
    let size = sizes.first { $0.size == size }?.size ?? (item.kind == "video" ? sizes.last : sizes.first)?.size ?? .scale(2)
    var request = StoreJobInputInput()
    switch size {
    case .scale(let scale): request.scale = scale
    case .target(let edge): request.target = edge
    case .largest: break
    }
    await submit(HttpapiJobFormInput(kind: "upscale", model: engine.id, parentId: item.id, request: request), saying: "Upscaling")
  }

  /// Shows one of an item's upscales in its place, or its original.
  func show(upscale: Int?, of item: StoreMedia) async {
    await perform { tell(.mediaUpdated(try await send(API.putMediaUpscale(id: item.id, body: HttpapiUpscaleFormInput(upscaleId: upscale))))) }
  }
}

/// An item's Upscale menu: its upscalers, each running at once, the size they make, and the version shown.
struct UpscaleMenu: View {
  @Environment(Session.self) private var session
  let item: StoreMedia
  var title = "Upscale"
  var versions: [StoreUpscale] = []

  private var catalogue: Catalogue { session.catalogue }

  var body: some View {
    Menu(title, systemImage: "arrow.up.left.and.arrow.down.right") {
      let engines = session.upscalers(for: item)
      if engines.isEmpty {
        Section("Already at the largest size") {}
      } else {
        let chosen = engines.first { $0.id == catalogue.preferences?.upscaleEngine } ?? engines[0]
        Section("Model") {
          ForEach(engines, id: \.id) { engine in
            Button(engine.name) {
              catalogue.save(StorePreferencesInput(upscaleEngine: engine.id))
              Task { await session.upscale(item, with: engine, to: size) }
            }
          }
        }
        let sizes = chosen.sizes(for: item)
        Picker("Size", selection: picked(sizes.map(\.size))) {
          ForEach(sizes, id: \.size) { made in
            Text("\(made.size.title) · \(made.width) × \(made.height)").tag(made.size)
          }
        }
        .pickerStyle(.inline)
        #if os(iOS)
          .menuActionDismissBehavior(.disabled)
        #endif
      }
      if !versions.isEmpty {
        Picker("Show", selection: Binding { item.upscaleId } set: { id in Task { await session.show(upscale: id, of: item) } }) {
          ForEach(versions, id: \.id) { version in
            Text("\(version.modelName) · \(version.width) × \(version.height)").tag(Int?.some(version.id))
          }
          Text("Original").tag(Int?.none)
        }
        .pickerStyle(.inline)
      }
    }
  }

  private var size: UpscaleSize { UpscaleSize(catalogue.preferences?.upscaleSize) }

  /// The size the account last chose, or the one that runs in its place where this item can't be it.
  private func picked(_ sizes: [UpscaleSize]) -> Binding<UpscaleSize> {
    Binding {
      sizes.contains(size) ? size : (item.kind == "video" ? sizes.last : sizes.first) ?? size
    } set: {
      catalogue.save(StorePreferencesInput(upscaleSize: $0.key))
    }
  }
}
