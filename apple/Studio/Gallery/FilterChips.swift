import StudioKit
import SwiftUI

/// The filters on, over the grid, each a tap from off.
struct FilterChips: View {
  @Environment(Session.self) private var session
  @Binding var query: GalleryQuery
  /// Studio's names for the values chosen.
  @State private var names: [String: String] = [:]

  private struct Chip: Identifiable {
    let id, title: String
    let off: (inout GalleryQuery) -> Void
  }

  private static let facets: [(name: String, values: WritableKeyPath<GalleryQuery, [String]>)] = [
    ("family", \.families), ("lora", \.loras), ("model", \.models), ("origin", \.origins), ("aspect", \.aspects), ("size", \.sizes), ("tag", \.tags),
  ]

  private var chosen: [String] { Self.facets.flatMap { facet in query[keyPath: facet.values].map { "\(facet.name) \($0)" } } }

  private var chips: [Chip] {
    var chips: [Chip] = []
    if let compared = query.compared { chips.append(Chip(id: "compared", title: compared ? "Compared" : "Standalone") { $0.compared = nil }) }
    if let days = query.days {
      chips.append(Chip(id: "days", title: GalleryQuery.ranges.first(where: { $0.value == days })?.title ?? "Past \(days) Days") { $0.days = nil })
    }
    if let length = query.length { chips.append(Chip(id: "length", title: length.title) { $0.length = nil }) }
    if query.originals { chips.append(Chip(id: "originals", title: "Originals Only") { $0.originals = false }) }
    if let rating = query.rating { chips.append(Chip(id: "rating", title: rating.title) { $0.rating = nil }) }
    if let viewed = query.viewed { chips.append(Chip(id: "viewed", title: viewed ? "Viewed" : "Unviewed") { $0.viewed = nil }) }
    for facet in Self.facets {
      for value in query[keyPath: facet.values] {
        let id = "\(facet.name) \(value)"
        chips.append(Chip(id: id, title: names[id] ?? name(value, of: facet.name)) { $0[keyPath: facet.values].removeAll { $0 == value } })
      }
    }
    return chips
  }

  var body: some View {
    let chips = chips
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(chips) { chip in
          Button { chip.off(&query) } label: {
            HStack(spacing: 5) {
              Text(chip.title).lineLimit(1)
              Image(systemName: "xmark").imageScale(.small)
            }
          }
          .accessibilityLabel("Remove \(chip.title)")
        }
        if chips.count > 1 {
          Button("Clear") { query = query.cleared() }.buttonStyle(.borderless).accessibilityLabel("Clear Filters")
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 4)
    }
    .scrollIndicators(.hidden)
    .buttonStyle(.bordered)
    .buttonBorderShape(.capsule)
    .tint(.accentColor)
    .font(.subheadline)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .accessibilityIdentifier("gallery-filters")
    .task(id: chosen) {
      guard chosen.contains(where: { names[$0] == nil }), let facets = try? await session.send(query.facets) else { return }
      for (name, values) in [("family", facets.families), ("lora", facets.loras), ("model", facets.models)] {
        for value in values { names["\(name) \(value.value)"] = value.label }
      }
    }
  }

  private func name(_ value: String, of facet: String) -> String {
    switch facet {
    case "lora": session.catalogue.loras[value]?.name ?? value
    case "model": session.catalogue.model(value)?.name ?? value
    case "origin": StoreMedia.named(origin: value)
    default: value
    }
  }
}

/// Narrows a chat's gallery to what one of its turns made, or widens it back.
struct ChatRuns: View {
  @Environment(Session.self) private var session
  @Binding var query: GalleryQuery
  let chat: GalleryScope
  @State private var runs: [StoreGallerySet] = []

  var body: some View {
    HStack {
      if runs.count > 1 {
        Menu {
          Picker("Run", selection: $query.view) {
            Text("Whole Chat").tag(chat)
            Section("Runs") {
              ForEach(runs, id: \.id) { run in Text(run.label).tag(GalleryScope.run(id: run.id, name: run.label)) }
            }
          }
          .pickerStyle(.inline)
        } label: {
          Label(query.view == chat ? "Whole Chat" : query.view.title, systemImage: "rectangle.stack").lineLimit(1)
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.capsule)
        .tint(query.view == chat ? .secondary : .accentColor)
        .font(.subheadline)
        .padding(.horizontal, 12)
        .padding(.vertical, 4)
        Spacer(minLength: 0)
      }
    }
    .task(id: query.kind) {
      guard let ref = chat.ref else { return }
      var (found, after): ([StoreGallerySet], String?) = ([], nil)
      repeat {
        guard let page = try? await session.send(API.getSets(cursor: after, kind: query.kind.rawValue, origin: ["chat"], originRef: ref)) else { return }
        found += page.items
        after = page.nextCursor.flatMap { $0.isEmpty ? nil : $0 }
      } while after != nil
      runs = found
    }
  }
}

extension StoreGallerySet {
  fileprivate var label: String { [title, name].compactMap { $0 }.first { !$0.isEmpty } ?? "Untitled Run" }
}
