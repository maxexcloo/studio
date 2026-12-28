import AppIntents
import StudioKit
import SwiftUI
import WidgetKit

/// The newest, or newest liked, pictures from the gallery, each opening its item.
struct RecentWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: "recent", intent: RecentChoice.self, provider: RecentProvider()) { RecentWidgetView(entry: $0) }
      .configurationDisplayName("Gallery")
      .description("What Studio made lately.")
      .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
      .contentMarginsDisabled()
  }
}

struct RecentChoice: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Gallery"
  static let description = IntentDescription("Chooses which pictures show.")

  enum Shown: String, AppEnum {
    case newest, liked

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Pictures"
    static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [.newest: "Newest", .liked: "Liked"]
  }

  @Parameter(title: "Show", default: .newest) var shown: Shown
}

struct RecentEntry: TimelineEntry {
  struct Picture: Identifiable {
    let id: Int
    let image: CGImage
    let label: String
  }

  var date = Date.now
  var pictures: [Picture] = []
  /// Why there are none, in words to show.
  var reason = ""
}

struct RecentProvider: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> RecentEntry { RecentEntry() }

  func snapshot(for choice: RecentChoice, in context: Context) async -> RecentEntry { await read(choice, context) }

  func timeline(for choice: RecentChoice, in context: Context) async -> Timeline<RecentEntry> {
    let entry = await read(choice, context)
    // The app asks for a new one when it saw something arrive, so this is only for when it wasn't open.
    return Timeline(entries: [entry], policy: .after(.now + (entry.reason.isEmpty ? 1800 : 300)))
  }

  private func read(_ choice: RecentChoice, _ context: Context) async -> RecentEntry {
    guard let session = try? await SessionStore().all().first else { return RecentEntry(reason: "Sign in to Studio") }
    let account = StudioAccount(session)
    let grid = RecentGrid(context.family)
    // The last answer stands in while Studio can't be reached; its pictures are kept already.
    let last = "recent \(choice.shown.rawValue) \(session)"
    var items: [StoreMedia] = []
    var reason = "Nothing here yet"
    do {
      let page = try await account.client.send(
        API.getMedia(
          kind: "image", limit: String(grid.count), sort: "newest", verdict: choice.shown == .liked ? "star" : nil))
      items = page.items
      UserDefaults.standard.set(items.map(\.id), forKey: last)
      await account.cache.save(items)
    } catch {
      if (error as? StudioError)?.isSignedOut == true { return RecentEntry(reason: "Sign in to Studio") }
      reason = error.localizedDescription
      for id in UserDefaults.standard.array(forKey: last) as? [Int] ?? [] {
        if let item = await account.cache.item(id) { items.append(item) }
      }
    }
    let side = CGSize(width: context.displaySize.width / Double(grid.columns) * 2, height: context.displaySize.height / Double(grid.rows) * 2)
    var pictures: [RecentEntry.Picture] = []
    for item in items.prefix(grid.count) {
      guard let image = try? await account.images.image(ImageRequest(media: item.id, .thumb, pixels: side)) else {
        reason = "Can't load the pictures"
        continue
      }
      pictures.append(RecentEntry.Picture(id: item.id, image: image, label: item.title.isEmpty ? "Picture" : item.title))
    }
    return RecentEntry(pictures: pictures, reason: pictures.isEmpty ? reason : "")
  }
}

/// How many pictures a size holds.
struct RecentGrid {
  let columns, rows: Int
  var count: Int { columns * rows }

  init(_ family: WidgetFamily) {
    switch family {
    case .systemMedium: (columns, rows) = (3, 1)
    case .systemLarge: (columns, rows) = (2, 2)
    default: (columns, rows) = (1, 1)
    }
  }
}

private struct RecentWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: RecentEntry

  var body: some View {
    let grid = RecentGrid(family)
    Group {
      if entry.pictures.isEmpty, !entry.reason.isEmpty {
        VStack(spacing: 6) {
          Image(systemName: "photo.on.rectangle.angled").font(.title2)
          Text(entry.reason).font(.footnote).multilineTextAlignment(.center)
        }
        .foregroundStyle(.secondary)
        .padding()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        VStack(spacing: 2) {
          ForEach(0..<grid.rows, id: \.self) { row in
            HStack(spacing: 2) {
              ForEach(0..<grid.columns, id: \.self) { column in
                let index = row * grid.columns + column
                if entry.pictures.indices.contains(index) {
                  tile(entry.pictures[index])
                } else {
                  // Before the first answer, where the pictures will be.
                  Rectangle().fill(entry.pictures.isEmpty ? AnyShapeStyle(.quaternary) : AnyShapeStyle(.clear))
                }
              }
            }
          }
        }
        .privacySensitive()
      }
    }
    .widgetURL(address(entry.pictures.first?.id))
    .containerBackground(.background, for: .widget)
  }

  private func tile(_ picture: RecentEntry.Picture) -> some View {
    Link(destination: address(picture.id)) {
      Color.clear
        .overlay {
          Image(decorative: picture.image, scale: 2)
            .resizable()
            .widgetAccentedRenderingMode(.fullColor)
            .aspectRatio(contentMode: .fill)
        }
        .clipped()
        .contentShape(.rect)
    }
    .accessibilityLabel(picture.label)
  }

  private func address(_ id: Int?) -> URL { URL(string: id.map { "studio://images/\($0)" } ?? "studio://images")! }
}
